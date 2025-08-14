import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { handleError, SyncError } from '../utils/error-handler.js';
import fetch from 'node-fetch';
import { createReadStream } from 'fs';
import { writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';

const CREATE_STAGED_UPLOAD = `
  mutation CreateStagedUpload($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) {
      stagedTargets {
        url
        resourceUrl
        parameters {
          name
          value
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const CREATE_FILE = `
  mutation CreateFile($files: [FileCreateInput!]!) {
    fileCreate(files: $files) {
      files {
        ... on MediaImage {
          id
          alt
        }
        ... on GenericFile {
          id
          alt
        }
        ... on Video {
          id
          alt
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export class FilesApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'files');
  }
  
  async apply(verbose = false) {
    const sourceFiles = this.db.db.prepare(`
      SELECT source_gid, url, alt, mime_type, size, json
      FROM source_files
      WHERE owner_type = 'file'
      AND source_gid NOT IN (
        SELECT source_gid FROM id_maps 
        WHERE resource_type = 'file' AND target_gid IS NOT NULL
      )
    `).all();
    
    if (!sourceFiles || sourceFiles.length === 0) {
      console.log(chalk.gray('  No files to apply'));
      return {
        created: 0
      };
    }
    
    this.showInitialProgress(verbose);
    
    let created = 0;
    
    for (let i = 0; i < sourceFiles.length; i++) {
      const sourceFile = sourceFiles[i];
      
      this.updateProgress(i + 1, sourceFiles.length, verbose);
      
      // Check if file has required data
      if (!sourceFile.url) {
        // Clear progress before throwing
        this.clearProgress(verbose);
        
        // Throw detailed error about the file
        const enhancedError = new SyncError(
          `File has no URL to download from`,
          {
            source_gid: sourceFile.source_gid,
            alt: sourceFile.alt,
            mime_type: sourceFile.mime_type,
            size: sourceFile.size,
            json: sourceFile.json ? JSON.parse(sourceFile.json) : null,
            message: 'This file was stored in the database without a URL. This usually indicates the file reference was extracted from a metaobject but the actual file data was never fetched.'
          }
        );
        throw enhancedError;
      }
      
      try {
        const targetFileId = await this.uploadFile(sourceFile);
        
        if (targetFileId) {
          this.db.setIdMap('file', sourceFile.source_gid, targetFileId);
          created++;
          
          if (verbose) {
            const filename = this.getFilename(sourceFile.url) || sourceFile.alt || 'file';
            console.log(chalk.green(`      Created: ${filename}`));
          }
        }
        
        // Add a small delay to make progress visible
        await this.delay(500);
        
      } catch (error) {
        // Clear progress before throwing
        this.clearProgress(verbose);
        
        // Throw the error to stop processing
        const enhancedError = new SyncError(
          `Failed to upload file: ${error.message}`,
          {
            source_gid: sourceFile.source_gid,
            url: sourceFile.url,
            alt: sourceFile.alt,
            mime_type: sourceFile.mime_type,
            size: sourceFile.size
          }
        );
        throw enhancedError;
      }
    }
    
    const results = { created };
    this.clearProgress(verbose);
    this.showCompletionMessage(results);
    
    return results;
  }
  
  async uploadFile(sourceFile) {
    
    const fileData = JSON.parse(sourceFile.json || '{}');
    const filename = this.getFilename(sourceFile.url) || `file_${randomBytes(8).toString('hex')}`;
    const tempPath = join(tmpdir(), filename);
    
    try {
      await this.downloadFile(sourceFile.url, tempPath);
      
      const fileSize = sourceFile.size || 0;
      const mimeType = sourceFile.mime_type || 'application/octet-stream';
      
      const stagedUploadInput = {
        resource: this.getResourceType(mimeType),
        filename: filename,
        mimeType: mimeType,
        fileSize: fileSize.toString()
      };
      
      const stagedResponse = await this.targetClient.request(CREATE_STAGED_UPLOAD, {
        variables: {
          input: [stagedUploadInput]
        }
      });
      
      if (stagedResponse.data.stagedUploadsCreate.userErrors.length > 0) {
        const error = stagedResponse.data.stagedUploadsCreate.userErrors[0];
        throw new Error(`Staged upload failed: ${error.message}`);
      }
      
      const stagedTarget = stagedResponse.data.stagedUploadsCreate.stagedTargets[0];
      
      await this.uploadToStaged(tempPath, stagedTarget);
      
      const fileCreateInput = {
        alt: sourceFile.alt || null,
        contentType: this.getContentType(mimeType),
        originalSource: stagedTarget.resourceUrl
      };
      
      const createResponse = await this.targetClient.request(CREATE_FILE, {
        variables: {
          files: [fileCreateInput]
        }
      });
      
      if (createResponse.data.fileCreate.userErrors.length > 0) {
        const error = createResponse.data.fileCreate.userErrors[0];
        throw new Error(`File creation failed: ${error.message}`);
      }
      
      const createdFile = createResponse.data.fileCreate.files[0];
      return createdFile.id;
      
    } finally {
      try {
        await unlink(tempPath);
      } catch (e) {
        // Ignore cleanup errors
      }
    }
  }
  
  async downloadFile(url, destPath) {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to download file: ${response.statusText}`);
    }
    
    const buffer = await response.buffer();
    await writeFile(destPath, buffer);
  }
  
  async uploadToStaged(filePath, stagedTarget) {
    const formData = new FormData();
    
    for (const param of stagedTarget.parameters) {
      formData.append(param.name, param.value);
    }
    
    const fileStream = createReadStream(filePath);
    formData.append('file', fileStream);
    
    const response = await fetch(stagedTarget.url, {
      method: 'POST',
      body: formData
    });
    
    if (!response.ok) {
      throw new Error(`Failed to upload to staged URL: ${response.statusText}`);
    }
  }
  
  getResourceType(mimeType) {
    if (mimeType.startsWith('image/')) return 'IMAGE';
    if (mimeType.startsWith('video/')) return 'VIDEO';
    return 'FILE';
  }
  
  getContentType(mimeType) {
    if (mimeType.startsWith('image/')) return 'IMAGE';
    if (mimeType.startsWith('video/')) return 'VIDEO';
    return 'FILE';
  }
  
  getFilename(url) {
    if (!url) return null;
    
    try {
      const urlObj = new URL(url);
      const pathname = urlObj.pathname;
      const parts = pathname.split('/');
      let filename = parts[parts.length - 1];
      
      if (filename.includes('?')) {
        filename = filename.split('?')[0];
      }
      
      return filename;
    } catch (error) {
      return null;
    }
  }
}