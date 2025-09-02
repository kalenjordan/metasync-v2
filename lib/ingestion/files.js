import { IngestionBase } from '../base/ingestion-base.js';
import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';
import { OutputFormatter } from '../utils/output.js';
import { formatSyncMessage } from '../utils/date-formatter.js';

const GET_FILES = `
  query GetFiles($first: Int!, $after: String, $query: String) {
    files(first: $first, after: $after, query: $query, sortKey: UPDATED_AT) {
      nodes {
        ... on MediaImage {
          id
          alt
          createdAt
          updatedAt
          image {
            url
            width
            height
          }
          mimeType
          originalSource {
            fileSize
          }
          fileStatus
        }
        ... on GenericFile {
          id
          alt
          createdAt
          updatedAt
          url
          mimeType
          originalFileSize
        }
        ... on Video {
          id
          alt
          createdAt
          updatedAt
          sources {
            url
            mimeType
            width
            height
            fileSize
          }
          originalSource {
            fileSize
          }
          duration
          fileStatus
        }
        ... on ExternalVideo {
          id
          alt
          createdAt
          updatedAt
          embedUrl
          originUrl
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const GET_PRODUCT_FILES = `
  query GetProductFiles($first: Int!, $after: String) {
    files(first: $first, after: $after, query: "used_in:product") {
      nodes {
        id
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const GET_FILE_BY_ID = `
  query GetFileById($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on MediaImage {
        id
        alt
        createdAt
        updatedAt
        image {
          url
          width
          height
        }
        mimeType
        originalSource {
          fileSize
        }
        fileStatus
      }
      ... on GenericFile {
        id
        alt
        createdAt
        updatedAt
        url
        mimeType
        originalFileSize
      }
      ... on Video {
        id
        alt
        createdAt
        updatedAt
        sources {
          url
          mimeType
          width
          height
          fileSize
        }
        originalSource {
          fileSize
        }
        duration
        fileStatus
      }
      ... on ExternalVideo {
        id
        alt
        createdAt
        updatedAt
        embedUrl
        originUrl
      }
    }
  }
`;

export class FilesIngestion extends IngestionBase {
  constructor(sourceClient, database, options = {}) {
    super(sourceClient, database, 'files', options);
    this.productFileIds = null; // Cache for product file IDs
  }
  
  async fetchProductFileIds(verbose = false) {
    if (this.productFileIds !== null) {
      return this.productFileIds;
    }
    
    if (verbose) {
      console.log(chalk.gray('    Fetching product-referenced file IDs...'));
    }
    
    this.productFileIds = new Set();
    let hasMore = true;
    let endCursor = null;
    
    while (hasMore) {
      try {
        const response = await this.sourceClient.request(GET_PRODUCT_FILES, {
          variables: { first: 250, after: endCursor }
        });
        
        const { nodes, pageInfo } = response.data.files;
        
        if (nodes && nodes.length > 0) {
          for (const node of nodes) {
            if (node && node.id) {
              this.productFileIds.add(node.id);
            }
          }
        }
        
        hasMore = pageInfo.hasNextPage;
        endCursor = pageInfo.endCursor;
      } catch (error) {
        console.warn(chalk.yellow(`    Warning: Could not fetch product files: ${error.message}`));
        // Return empty set on error, allowing sync to continue
        return new Set();
      }
    }
    
    if (verbose) {
      console.log(chalk.gray(`    Found ${this.productFileIds.size} product-referenced files to skip`));
    }
    
    return this.productFileIds;
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursorData = fresh ? null : this.getCursorData();
    let syncedThrough = cursorData?.synced_through || '1970-01-01T00:00:00Z';
    // Don't use saved endCursor - always start fresh for time-based queries
    let endCursor = null;
    
    if (cursorData && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from ${syncedThrough}`);
    }
    
    // Fetch product file IDs to skip them during ingestion
    const productFileIds = await this.fetchProductFileIds(verbose);
    
    const counts = { created: 0, updated: 0, total: 0, externalVideosSkipped: 0, productFilesSkipped: 0 };
    let hasMore = true;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    let latestTimestamp = syncedThrough;  // Track latest timestamp separately
    
    while (hasMore && (!limit || counts.total < limit)) {
      // Fetch all files updated after the sync point
      // We'll filter out product-referenced files after fetching
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(250, limit - counts.total) : 250;
      
      if (verbose) {
        console.log(chalk.gray(`    Filtering with query: ${query}`));
      } else {
        process.stdout.write(chalk.cyan(`\r  Ingesting files:`) + ` ${counts.total} processed...`);
      }
      
      try {
        const response = await this.sourceClient.request(GET_FILES, {
          variables: { first: pageSize, after: endCursor, query }
        });
        
        const { nodes, pageInfo } = response.data.files;
        
        if (!nodes || nodes.length === 0) {
          emptyPages++;
          if (emptyPages >= maxEmptyPages || !pageInfo.hasNextPage) {
            break;
          }
          endCursor = pageInfo.endCursor;
          continue;
        }
        
        emptyPages = 0;
        
        // Filter out null nodes, external videos, and product-referenced files
        const validNodes = [];
        let externalVideoCount = 0;
        let productFileCount = 0;
        
        for (const node of nodes) {
          if (!node || !node.id) continue;
          
          // Check if it's an external video (has embedUrl or originUrl)
          if (node.embedUrl || node.originUrl) {
            externalVideoCount++;
            counts.externalVideosSkipped++;
            if (verbose) {
              console.log(chalk.yellow(`    Skipping external video: ${node.alt || node.id}`));
            }
            continue;
          }
          
          // Check if it's a product-referenced file
          if (productFileIds.has(node.id)) {
            productFileCount++;
            counts.productFilesSkipped++;
            if (verbose) {
              console.log(chalk.gray(`    Skipping product-referenced file: ${node.alt || node.id}`));
            }
            continue;
          }
          
          validNodes.push(node);
        }
        
        if (verbose && validNodes.length < nodes.length - externalVideoCount - productFileCount) {
          console.log(chalk.yellow(`    Warning: Filtered out ${nodes.length - validNodes.length - externalVideoCount - productFileCount} null/invalid file(s) from API response`));
        }
        
        for (const file of validNodes) {
          await this.processFile(file, counts, verbose);
          counts.total++;
        }
        
        // Track the last item's timestamp for saving to cursor
        // But DON'T update syncedThrough - keep using the original from cursor
        if (validNodes.length > 0) {
          const lastFile = validNodes[validNodes.length - 1];
          latestTimestamp = lastFile.updatedAt;
        }
        
        endCursor = pageInfo.endCursor;
        hasMore = pageInfo.hasNextPage;
        
        // Save the latest timestamp we've seen, NULL for endCursor
        this.db.setCursor('files', latestTimestamp, null);
        
      } catch (error) {
        if (!verbose) OutputFormatter.clearLine();
        OutputFormatter.error(`Error ingesting files: ${error.message}`);
        throw error;
      }
    }
    
    // Clear progress line if not in verbose mode
    if (!verbose) {
      OutputFormatter.clearLine();
    }
    
    const message = `  ✓ Ingested ${counts.total} files (${counts.created} created, ${counts.updated} updated)`;
    
    const finalMessage = formatSyncMessage(message, syncedThrough === '1970-01-01T00:00:00Z' ? null : syncedThrough, fresh);
    OutputFormatter.success(finalMessage + '*');
    
    // Show skipped file notes in verbose mode
    if (verbose) {
      if (counts.productFilesSkipped > 0) {
        OutputFormatter.gray(`    Note: ${counts.productFilesSkipped} product-referenced file(s) skipped`);
      }
      if (counts.externalVideosSkipped > 0) {
        OutputFormatter.gray(`    Note: ${counts.externalVideosSkipped} external video(s) skipped`);
      }
    }
    
    return counts.total;
  }
  
  async processFile(file, counts, verbose) {
    // Validate file has required data
    if (!file || !file.id) {
      if (verbose) {
        console.log(chalk.yellow(`    Warning: Skipping file without ID`));
      }
      return;
    }
    
    // Check if file already exists
    const existing = this.db.db.prepare(
      'SELECT source_gid FROM source_files WHERE source_gid = ?'
    ).get(file.id);
    
    // Normalize file data for database storage
    const fileData = this.normalizeFileData(file);
    
    // Skip if normalization failed to produce a valid gid
    if (!fileData.gid) {
      if (verbose) {
        console.log(chalk.yellow(`    Warning: Skipping file with invalid data`));
      }
      return;
    }
    
    // For top-level files, use 'SHOP' as the owner
    this.db.upsertSourceFile({
      gid: fileData.gid,
      ownerGid: 'SHOP',  // Top-level files belong to the shop itself
      ownerType: 'SHOP',
      fieldKey: null,
      url: fileData.url,
      mimeType: fileData.mimeType,
      size: fileData.size,
      width: fileData.width,
      height: fileData.height,
      alt: fileData.alt,
      createdAt: fileData.createdAt,
      json: JSON.stringify(file)
    });
    
    if (!existing) {
      counts.created++;
      if (verbose) {
        console.log(chalk.gray(`    Created: ${file.alt || file.id}`));
      }
    } else {
      counts.updated++;
      if (verbose) {
        console.log(chalk.gray(`    Updated: ${file.alt || file.id}`));
      }
    }
  }
  
  normalizeFileData(file) {
    const data = {
      gid: file.id,
      alt: file.alt || null,
      createdAt: file.createdAt,
      mimeType: file.mimeType || null,
      size: null,
      width: null,
      height: null,
      url: null
    };
    
    // Determine the file type - GraphQL includes __typename in inline fragments
    const fileType = file.__typename || this.detectFileType(file);
    
    // Extract file size based on type
    if (fileType === 'MediaImage') {
      data.size = file.originalSource?.fileSize || null;
      if (file.image) {
        data.url = file.image.url;
        data.width = file.image.width;
        data.height = file.image.height;
      }
    } else if (fileType === 'GenericFile') {
      data.size = file.originalFileSize || null;
      data.url = file.url;
    } else if (fileType === 'Video') {
      data.size = file.originalSource?.fileSize || null;
      // For videos, pick the first source URL
      if (file.sources && file.sources.length > 0) {
        data.url = file.sources[0].url;
        data.width = file.sources[0].width;
        data.height = file.sources[0].height;
      }
    }
    
    return data;
  }
  
  detectFileType(file) {
    if (file.image) return 'MediaImage';
    if (file.originalFileSize !== undefined) return 'GenericFile';
    if (file.sources) return 'Video';
    return 'Unknown';
  }
  
  async fetchMissingFileReferences(verbose = false) {
    // Find all file references that don't have URLs yet
    const missingFiles = this.db.db.prepare(`
      SELECT DISTINCT source_gid 
      FROM source_files 
      WHERE (url IS NULL OR url = '') 
      AND source_gid IS NOT NULL 
      AND source_gid != ''
    `).all();
    
    if (missingFiles.length === 0) {
      return;
    }
    
    if (verbose) {
      console.log(chalk.gray(`    Fetching ${missingFiles.length} referenced files...`));
    }
    
    // Fetch files in batches of 50
    const batchSize = 50;
    let fetchedCount = 0;
    
    for (let i = 0; i < missingFiles.length; i += batchSize) {
      const batch = missingFiles.slice(i, i + batchSize);
      const fileIds = batch.map(f => f.source_gid);
      
      try {
        await this.fetchFilesByIds(fileIds);
        fetchedCount += fileIds.length;
        
        if (verbose) {
          console.log(chalk.gray(`      Fetched ${fetchedCount}/${missingFiles.length} files`));
        }
      } catch (error) {
        console.warn(chalk.yellow(`  Warning: Failed to fetch some file references: ${error.message}`));
      }
    }
    
    if (verbose) {
      console.log(chalk.green(`    ✓ Fetched ${fetchedCount} referenced files`));
    }
  }
  
  async fetchFilesByIds(fileIds) {
    if (!fileIds || fileIds.length === 0) {
      return [];
    }
    
    try {
      const response = await this.sourceClient.request(GET_FILE_BY_ID, {
        variables: { ids: fileIds }
      });
      
      if (!response.data?.nodes) {
        return [];
      }
      
      const files = response.data.nodes.filter(node => node !== null);
      
      // Store each file in the database (skip external videos)
      // These are fetched by ID, likely referenced from somewhere
      for (const file of files) {
        // Skip external videos
        if (file.embedUrl || file.originUrl) {
          console.log(chalk.yellow(`    Skipping external video reference: ${file.alt || file.id}`));
          continue;
        }
        const fileData = this.normalizeFileData(file);
        
        // Check if this file already exists (referenced from metaobject/metafield)
        const existing = this.db.db.prepare(
          'SELECT owner_gid, owner_type, field_key FROM source_files WHERE source_gid = ?'
        ).get(fileData.gid);
        
        if (existing) {
          // Update existing file record with fetched data
          this.db.upsertSourceFile({
            gid: fileData.gid,
            ownerGid: existing.owner_gid,  // Keep original owner
            ownerType: existing.owner_type,
            fieldKey: existing.field_key,
            url: fileData.url,
            mimeType: fileData.mimeType,
            size: fileData.size,
            width: fileData.width,
            height: fileData.height,
            alt: fileData.alt,
            createdAt: fileData.createdAt,
            json: JSON.stringify(file)
          });
        } else {
          // New file, mark as referenced
          this.db.upsertSourceFile({
            gid: fileData.gid,
            ownerGid: 'REFERENCED',  // Mark as referenced file
            ownerType: 'REFERENCED',
            fieldKey: null,
            url: fileData.url,
            mimeType: fileData.mimeType,
            size: fileData.size,
            width: fileData.width,
            height: fileData.height,
            alt: fileData.alt,
            createdAt: fileData.createdAt,
            json: JSON.stringify(file)
          });
        }
      }
      
      return files;
    } catch (error) {
      const enhancedError = new SyncError(
        `Failed to fetch files by IDs: ${error.message}`,
        {
          fileIds,
          originalError: error.message
        }
      );
      handleError(enhancedError, 'GET_FILE_BY_ID', { fileIds }, false);
      throw enhancedError;
    }
  }
}