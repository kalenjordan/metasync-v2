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
    if (fresh) {
      this.clearCursor();
    }
    
    this.showInitialProgress(verbose);
    
    const processFunc = (file) => this.processFile(file);
    const cursor = this.getCursor();
    const variables = {
      first: 250
    };
    if (cursor) {
      variables.after = cursor;
    }
    
    try {
      const results = await this.paginatedFetch(
        GET_FILES,
        variables,
        'data.files',
        processFunc,
        { verbose, limit }
      );
      
      this.clearProgress(verbose);
      this.showCompletionMessage(results);
      this.clearCursor();
      
      return results;
    } catch (error) {
      this.clearProgress(verbose);
      const enhancedError = new SyncError(
        `Failed to fetch files: ${error.message}`,
        {
          cursor: this.getCursor(),
          originalError: error.message
        }
      );
      handleError(enhancedError, 'GET_FILES', { cursor: this.getCursor() }, false);
      throw enhancedError;
    }
  }
  
  processFile(file) {
    // Skip empty/null files
    if (!file || !file.id) {
      return { skipped: true };
    }
    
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
        return { updated: true };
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
        return { created: true };
      }
    } catch (error) {
      throw new Error(`Error processing file ${file.id}: ${error.message}`);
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
      data.url = file.url;
      data.size = file.originalFileSize || null;
    } else if (fileType === 'Video') {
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
  
  detectFileType(file) {
    // Fallback detection based on available fields
    if (file.image) return 'MediaImage';
    if (file.sources) return 'Video';
    if (file.url && !file.image && !file.sources) return 'GenericFile';
    return null;
  }
  
  async fetchMissingFileReferences(verbose = false) {
    // Get all file references that don't have URLs (extracted from metaobjects)
    const missingFiles = this.db.db.prepare(`
      SELECT source_gid, owner_gid, owner_type, field_key 
      FROM source_files 
      WHERE url IS NULL
    `).all();
    
    if (!missingFiles || missingFiles.length === 0) {
      return { fetched: 0 };
    }
    
    if (verbose) {
      console.log(chalk.cyan(`    Fetching ${missingFiles.length} file references from metaobjects...`));
    }
    
    let fetched = 0;
    
    // Process in batches of 50
    const batchSize = 50;
    for (let i = 0; i < missingFiles.length; i += batchSize) {
      const batch = missingFiles.slice(i, i + batchSize);
      const gids = batch.map(f => f.source_gid);
      
      try {
        const response = await this.sourceClient.request(GET_FILE_BY_ID, {
          variables: { ids: gids }
        });
        
        if (response.data && response.data.nodes) {
          for (const file of response.data.nodes) {
            if (!file) continue; // null means the file doesn't exist
            
            const fileData = this.normalizeFileData(file);
            const originalFile = batch.find(f => f.source_gid === file.id);
            
            // Update the existing record with the fetched data
            this.db.upsertSourceFile({
              gid: fileData.gid,
              ownerGid: originalFile.owner_gid,
              ownerType: originalFile.owner_type,
              fieldKey: originalFile.field_key,
              url: fileData.url,
              mimeType: fileData.mimeType,
              size: fileData.size,
              width: fileData.width,
              height: fileData.height,
              alt: fileData.alt,
              createdAt: fileData.createdAt,
              json: JSON.stringify(file)
            });
            fetched++;
          }
        }
      } catch (error) {
        console.log(chalk.yellow(`      Warning: Failed to fetch batch of file references: ${error.message}`));
      }
    }
    
    if (verbose) {
      console.log(chalk.green(`      Fetched ${fetched} file references`));
    }
    
    return { fetched };
  }
}