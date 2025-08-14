import { IngestionBase } from '../base/ingestion-base.js';
import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

const GET_FILES = `
  query GetFiles($first: Int!, $after: String) {
    files(first: $first, after: $after, sortKey: CREATED_AT) {
      edges {
        node {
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
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

export class FilesIngestion extends IngestionBase {
  constructor(database, sourceClient, options = {}) {
    super(sourceClient, database, 'files');
    this.verbose = options.verbose || false;
    this.limit = options.limit || null;
  }
  
  async ingest() {
    let hasNextPage = true;
    let cursor = null;
    let totalIngested = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    const filesPerRequest = 250;
    
    cursor = this.getCursor();
    if (cursor && this.verbose) {
      console.log(chalk.gray(`    Resuming from cursor...`));
    }
    
    while (hasNextPage) {
      try {
        const response = await this.sourceClient.request(GET_FILES, {
          variables: {
            first: this.limit && (this.limit - totalIngested) < filesPerRequest ? 
              (this.limit - totalIngested) : filesPerRequest,
            after: cursor
          }
        });
        
        const files = response.data.files.edges.map(edge => edge.node);
        const pageCreated = this.ingestBatch(files);
        
        totalIngested += files.length;
        totalCreated += pageCreated.created;
        totalUpdated += pageCreated.updated;
        
        if (this.verbose && files.length > 0) {
          process.stdout.write(`\r    Processing files... ${totalIngested} total`);
        }
        
        hasNextPage = response.data.files.pageInfo.hasNextPage;
        cursor = response.data.files.pageInfo.endCursor;
        
        if (cursor) {
          this.saveCursor(cursor);
        }
        
        if (this.limit && totalIngested >= this.limit) {
          hasNextPage = false;
        }
      } catch (error) {
        const enhancedError = new SyncError(
          `Failed to fetch files: ${error.message}`,
          {
            cursor: cursor,
            totalIngested: totalIngested,
            originalError: error.message
          }
        );
        handleError(enhancedError, 'GET_FILES', { cursor }, false);
        break;
      }
    }
    
    if (this.verbose) {
      process.stdout.write('\r'); // Clear the line
    }
    
    console.log(chalk.green(`  ✓ Ingested ${totalIngested} files (${totalCreated} created, ${totalUpdated} updated)`));
    
    return {
      total: totalIngested,
      created: totalCreated,
      updated: totalUpdated
    };
  }
  
  ingestBatch(files) {
    let created = 0;
    let updated = 0;
    
    for (const file of files) {
      try {
        const fileData = this.normalizeFileData(file);
        
        const existing = this.db.db.prepare(
          'SELECT source_gid FROM source_files WHERE source_gid = ?'
        ).get(fileData.gid);
        
        if (existing) {
          this.db.db.prepare(`
            UPDATE source_files SET 
              url = ?, mime_type = ?, size = ?, width = ?, height = ?, 
              alt = ?, created_at = ?, json = ?
            WHERE source_gid = ?
          `).run(
            fileData.url,
            fileData.mimeType,
            fileData.size,
            fileData.width,
            fileData.height,
            fileData.alt,
            fileData.createdAt,
            JSON.stringify(file),
            fileData.gid
          );
          updated++;
        } else {
          this.db.db.prepare(`
            INSERT INTO source_files (
              source_gid, owner_gid, owner_type, field_key, 
              url, mime_type, size, width, height, alt, created_at, json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            fileData.gid,
            fileData.gid, // For direct file ingestion, owner is itself
            'file',
            null,
            fileData.url,
            fileData.mimeType,
            fileData.size,
            fileData.width,
            fileData.height,
            fileData.alt,
            fileData.createdAt,
            JSON.stringify(file)
          );
          created++;
        }
      } catch (error) {
        if (this.verbose) {
          console.log(chalk.red(`\n    Error processing file ${file.id}: ${error.message}`));
        }
      }
    }
    
    return { created, updated };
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
    
    // Extract file size based on type
    if (file.__typename === 'MediaImage') {
      data.size = file.originalSource?.fileSize || null;
      if (file.image) {
        data.url = file.image.url;
        data.width = file.image.width;
        data.height = file.image.height;
      }
    } else if (file.__typename === 'GenericFile') {
      data.url = file.url;
      data.size = file.originalFileSize || null;
    } else if (file.__typename === 'Video') {
      data.size = file.originalSource?.fileSize || null;
      if (file.sources && file.sources.length > 0) {
        const source = file.sources[0];
        data.url = source.url;
        data.width = source.width;
        data.height = source.height;
        data.mimeType = source.mimeType || file.mimeType;
        // Use source file size if original not available
        if (!data.size && source.fileSize) {
          data.size = source.fileSize;
        }
      }
    }
    
    return data;
  }
}