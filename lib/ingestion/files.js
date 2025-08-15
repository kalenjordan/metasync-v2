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
    }
  }
`;

export class FilesIngestion extends IngestionBase {
  constructor(sourceClient, database, options = {}) {
    super(sourceClient, database, 'files', options);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursorData = fresh ? null : this.getCursorData();
    let syncedThrough = cursorData?.synced_through || '1970-01-01T00:00:00Z';
    // Don't use saved endCursor - always start fresh for time-based queries
    let endCursor = null;
    
    if (cursorData && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from ${syncedThrough}`);
    }
    
    const counts = { created: 0, updated: 0, total: 0 };
    let hasMore = true;
    let emptyPages = 0;
    const maxEmptyPages = 3;
    let latestTimestamp = syncedThrough;  // Track latest timestamp separately
    
    while (hasMore && (!limit || counts.total < limit)) {
      const query = `updated_at:>'${syncedThrough}'`;
      const pageSize = limit ? Math.min(250, limit - counts.total) : 250;
      
      if (verbose) {
        console.log(chalk.gray(`    Filtering with query: ${query}`));
      } else {
        OutputFormatter.progress(counts.total, counts.total, 'Ingesting files');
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
        
        for (const file of nodes) {
          await this.processFile(file, counts, verbose);
          counts.total++;
        }
        
        // Track the last item's timestamp for saving to cursor
        // But DON'T update syncedThrough - keep using the original from cursor
        if (nodes.length > 0) {
          const lastFile = nodes[nodes.length - 1];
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
    
    if (!verbose) OutputFormatter.clearLine();
    const message = `✓ Ingested ${counts.total} files (${counts.created} created, ${counts.updated} updated)`;
    
    let finalMessage;
    if (fresh || syncedThrough === '1970-01-01T00:00:00Z') {
      finalMessage = `  ${message} - since beginning`;
    } else {
      finalMessage = `  ${message} - ${formatSyncMessage(syncedThrough)}*`;
    }
    
    OutputFormatter.success(finalMessage);
    return counts.total;
  }
  
  async processFile(file, counts, verbose) {
    // Check if file already exists
    const existing = this.db.db.prepare(
      'SELECT source_gid FROM source_files WHERE source_gid = ?'
    ).get(file.id);
    
    // Normalize file data for database storage
    const fileData = this.normalizeFileData(file);
    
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
    // For now, this is a no-op since we're fetching files directly
    // In the future, we could track references from metaobjects/metafields
    // and fetch any missing files here
    return;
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
      
      // Store each file in the database
      // These are fetched by ID, likely referenced from somewhere
      for (const file of files) {
        const fileData = this.normalizeFileData(file);
        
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