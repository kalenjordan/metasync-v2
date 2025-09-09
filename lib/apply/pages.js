import { ApplyBase } from '../base/apply-base.js';
import { OutputFormatter, ProgressTracker } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { handleError } from '../utils/error-handler.js';
import chalk from 'chalk';

const CREATE_PAGE_MUTATION = `
  mutation CreatePage($page: PageCreateInput!) {
    pageCreate(page: $page) {
      page {
        id
        handle
        title
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_PAGE_MUTATION = `
  mutation UpdatePage($id: ID!, $page: PageUpdateInput!) {
    pageUpdate(id: $id, page: $page) {
      page {
        id
        handle
        title
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const GET_ALL_PAGES_QUERY = `
  query GetAllPages($first: Int!, $after: String) {
    pages(first: $first, after: $after) {
      edges {
        node {
          id
          handle
          title
          updatedAt
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class PagesApply extends ApplyBase {
  constructor(database, targetClient) {
    super(database, targetClient, 'pages');
  }
  
  async apply(verbose = false) {
    const counts = { created: 0, updated: 0, skipped: 0, errors: 0 };
    
    // Get pages to process
    const cursor = this.getCursor(verbose);
    const pages = this.db.db.prepare(`
      SELECT * FROM source_pages 
      ${cursor ? 'WHERE source_gid > ?' : ''}
      ORDER BY source_gid
    `).all(cursor ? [cursor] : []);
    
    if (pages.length === 0) {
      // Show summary message
      console.log(chalk.green(`  ✓ Applied 0 pages (0 created, 0 updated)`));
      return counts;
    }
    
    // Initialize progress tracker
    const progress = new ProgressTracker('pages', 'Applying');
    if (!verbose) {
      progress.showInitial(verbose);
    }
    
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      let pageData;
      
      try {
        pageData = JSON.parse(page.json);
        if (!verbose) {
          progress.update(i + 1, pages.length, verbose);
        }
        
        // Check if page exists in target
        const existingMapping = this.db.db.prepare(`
          SELECT target_gid FROM id_maps 
          WHERE resource_type = 'pages' AND source_gid = ?
        `).get(page.source_gid);
        
        if (existingMapping?.target_gid) {
          // Update existing page
          const updated = await this.updatePage(existingMapping.target_gid, pageData, verbose);
          if (updated) {
            counts.updated++;
          } else {
            counts.skipped++;
          }
        } else {
          // Create new page
          const created = await this.createPage(pageData, verbose);
          if (created) {
            this.saveMapping(page.source_gid, created.id, pageData.handle);
            counts.created++;
          } else {
            // createPage returns null for both errors and skipped pages
            // If there's a notice about skipping, count as skipped, otherwise as error
            const hasSkipNotice = this.notices?.some(notice => 
              notice.includes(`Page '${pageData.handle}' already exists`) ||
              notice.includes(`Page '${pageData.handle}' created without template`)
            );
            if (hasSkipNotice) {
              counts.skipped++;
            } else {
              counts.errors++;
            }
          }
        }
        
        // Save cursor after successful processing
        this.saveCursor(page.source_gid);
        
      } catch (error) {
        counts.errors++;
        const handle = pageData?.handle || 'unknown';
        if (verbose) {
          OutputFormatter.error(`    Error applying page ${handle}: ${error.message}`, 4);
        }
      }
    }
    
    // Complete progress tracking
    counts.total = pages.length;
    progress.complete(counts, { verbose });
    
    if (counts.created === 0 && counts.updated === 0) {
      this.clearCursor();
    }
    
    // Include notices in the returned counts object
    if (this.notices && this.notices.length > 0) {
      counts.notices = this.notices;
    }
    
    return counts;
  }
  
  async findPageByHandle(handle) {
    try {
      // Use the existing GET_ALL_PAGES_QUERY to find pages by handle
      let hasNextPage = true;
      let cursor = null;
      
      while (hasNextPage) {
        const cursorPart = cursor ? `, after: "${cursor}"` : '';
        const query = `query {
          pages(first: 50${cursorPart}) {
            edges {
              node {
                id
                handle
                title
                updatedAt
              }
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }`;
        
        const response = await this.targetClient.request(query, {});
        const pages = response.data?.pages?.edges || [];
        
        // Check if we found a page with exact handle match
        for (const edge of pages) {
          if (edge.node.handle === handle) {
            return edge.node;
          }
        }
        
        hasNextPage = response.data?.pages?.pageInfo?.hasNextPage || false;
        cursor = response.data?.pages?.pageInfo?.endCursor;
      }
      
      return null;
    } catch (error) {
      // Page doesn't exist or error occurred
      return null;
    }
  }
  
  async createPage(pageData, verbose) {
    if (!pageData) {
      throw new Error('pageData is null or undefined');
    }
    
    const input = {
      handle: pageData.handle,
      title: pageData.title,
      body: pageData.body || '',
      templateSuffix: pageData.templateSuffix || null
    };
    
    // Add metafields if present
    if (pageData.metafields?.edges?.length > 0) {
      input.metafields = await this.prepareMetafields(pageData.metafields.edges);
    }
    
    // Log the input for debugging if it fails
    if (verbose) {
      OutputFormatter.gray(`    Creating page: ${pageData.handle}`, 4);
    }
    
    // Try to create page with templateSuffix first
    let response = await this.executeMutationWithoutExit(CREATE_PAGE_MUTATION, 
      { page: input },
      { 
        operation: `Creating page: ${pageData.handle}`,
        resource: { handle: pageData.handle, title: pageData.title, input },
        verbose
      }
    );
    
    // Check if page already exists by handle
    if (!response.success && response.error?.message?.includes('Handle has already been taken')) {
      // Find the existing page and create mapping
      const existingPage = await this.findPageByHandle(pageData.handle);
      if (existingPage) {
        // Add notice and return the existing page so mapping is created
        if (!this.notices) {
          this.notices = [];
        }
        this.notices.push(`Page '${pageData.handle}' already exists in target store - created mapping`);
        if (verbose) {
          OutputFormatter.gray(`    Page already exists: ${pageData.handle}`, 4);
        }
        return existingPage;
      } else {
        // Couldn't find existing page, just skip
        if (!this.notices) {
          this.notices = [];
        }
        this.notices.push(`Page '${pageData.handle}' already exists in target store - skipped`);
        if (verbose) {
          OutputFormatter.gray(`    Page already exists: ${pageData.handle}`, 4);
        }
        return null;
      }
    }
    
    // If failed due to templateSuffix, retry without it
    if (!response.success && pageData.templateSuffix) {
      const errorMessage = response.error?.message || '';
      
      // Check if the error is related to templateSuffix
      // Common error patterns: "templateSuffix", "template not found", etc.
      const shouldRetryWithoutTemplate = errorMessage.includes('PageCreateInput') || 
                                          errorMessage.includes('templateSuffix') ||
                                          errorMessage.includes('template');
      
      if (shouldRetryWithoutTemplate) {
        // Track the notice for later display
        if (!this.notices) {
          this.notices = [];
        }
        this.notices.push(`Page '${pageData.handle}' created without template suffix '${pageData.templateSuffix}' (template not found in target store)`);
        
        if (verbose) {
          OutputFormatter.warning(`    Template '${pageData.templateSuffix}' not found, retrying without template suffix`, 4);
        }
        
        // Retry without templateSuffix - set to null instead of deleting
        const inputWithoutTemplate = { 
          ...input,
          templateSuffix: null 
        };
        
        response = await this.executeMutation(CREATE_PAGE_MUTATION,
          { page: inputWithoutTemplate },
          {
            operation: `Creating page: ${pageData.handle} (without template)`,
            resource: { handle: pageData.handle, title: pageData.title, input: inputWithoutTemplate },
            verbose
          }
        );
      } else {
        // If it's not a template error, fail normally
        await this.executeMutation(CREATE_PAGE_MUTATION,
          { page: input },
          {
            operation: `Creating page: ${pageData.handle}`,
            resource: { handle: pageData.handle, title: pageData.title, input },
            verbose
          }
        );
      }
    }
    
    if (!response.success) {
      if (verbose) {
        OutputFormatter.error(`    Failed to create page: ${pageData.handle}`, 4);
      }
      return null;
    }
    
    if (response.data?.data?.pageCreate?.page) {
      if (verbose) {
        OutputFormatter.success(`Created page: ${pageData.handle}`, 4);
      }
      return response.data.data.pageCreate.page;
    }
    
    // Check for user errors
    if (response.data?.data?.pageCreate?.userErrors?.length > 0) {
      const errors = response.data.data.pageCreate.userErrors;
      if (verbose) {
        OutputFormatter.error(`    Page creation errors for ${pageData.handle}: ${errors.map(e => e.message).join(', ')}`, 4);
      }
    }
    
    return null;
  }
  
  async updatePage(targetGid, pageData, verbose) {
    const input = {
      title: pageData.title,
      body: pageData.body || '',
      templateSuffix: pageData.templateSuffix || null,
      isPublished: pageData.publishedAt ? true : false
    };
    
    // Add metafields if present
    if (pageData.metafields?.edges?.length > 0) {
      input.metafields = await this.prepareMetafields(pageData.metafields.edges);
    }
    
    // Try to update page with templateSuffix first
    let response = await this.executeMutationWithoutExit(UPDATE_PAGE_MUTATION,
      { id: targetGid, page: input },
      {
        operation: `Updating page: ${pageData.handle}`,
        resource: pageData,
        verbose
      }
    );
    
    // If failed due to templateSuffix, retry without it
    if (!response.success && pageData.templateSuffix) {
      const errorMessage = response.error?.message || '';
      
      // For consistency with createPage, if we get ANY PageUpdateInput error and we have a templateSuffix,
      // assume it might be the issue and retry without it
      const shouldRetryWithoutTemplate = errorMessage.includes('PageUpdateInput');
      
      if (shouldRetryWithoutTemplate) {
        // Track the notice for later display
        if (!this.notices) {
          this.notices = [];
        }
        this.notices.push(`Page '${pageData.handle}' updated without template suffix '${pageData.templateSuffix}' (template not found in target store)`);
        
        if (verbose) {
          OutputFormatter.warning(`    Template '${pageData.templateSuffix}' not found, retrying without template suffix`, 4);
        }
        
        // Retry without templateSuffix - set to null instead of deleting
        const inputWithoutTemplate = { 
          ...input,
          templateSuffix: null 
        };
        
        response = await this.executeMutation(UPDATE_PAGE_MUTATION,
          { id: targetGid, page: inputWithoutTemplate },
          {
            operation: `Updating page: ${pageData.handle} (without template)`,
            resource: pageData,
            verbose
          }
        );
      } else {
        // If it's not a template error, fail normally
        await this.executeMutation(UPDATE_PAGE_MUTATION,
          { id: targetGid, page: input },
          {
            operation: `Updating page: ${pageData.handle}`,
            resource: pageData,
            verbose
          }
        );
      }
    }
    
    if (!response.success) {
      if (verbose) {
        OutputFormatter.error(`    Failed to update page: ${pageData.handle}`, 4);
      }
      return null;
    }
    
    if (response.data?.data?.pageUpdate?.page) {
      if (verbose) {
        OutputFormatter.gray(`    Updated page: ${pageData.handle}`, 4);
      }
      return response.data.data.pageUpdate.page;
    }
    
    // Check for user errors
    if (response.data?.data?.pageUpdate?.userErrors?.length > 0) {
      const errors = response.data.data.pageUpdate.userErrors;
      if (verbose) {
        OutputFormatter.error(`    Page update errors for ${pageData.handle}: ${errors.map(e => e.message).join(', ')}`, 4);
      }
    }
    
    return null;
  }
  
  async prepareMetafields(metafieldEdges) {
    const metafields = [];
    
    for (const { node: metafield } of metafieldEdges) {
      // Map any references if needed
      const mappedValue = await this.mapMetafieldValue(metafield);
      
      if (mappedValue !== null) {
        metafields.push({
          namespace: metafield.namespace,
          key: metafield.key,
          value: mappedValue,
          type: metafield.type
        });
      }
    }
    
    return metafields.length > 0 ? metafields : undefined;
  }
  
  async mapMetafieldValue(metafield) {
    // Handle reference types
    if (metafield.type?.includes('reference')) {
      // Reference mapping would be handled by DeferredResolver
      // For now, skip references
      return null;
    }
    
    return metafield.value;
  }
  
  saveMapping(sourceGid, targetGid, handle) {
    this.db.db.prepare(`
      INSERT OR REPLACE INTO id_maps (resource_type, source_gid, target_gid, handle)
      VALUES ('pages', ?, ?, ?)
    `).run(sourceGid, targetGid, handle);
  }
}