import chalk from 'chalk';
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

export class FilesApply {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.verbose = options.verbose || false;
  }
  
  async apply() {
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
        created: 0,
        errors: 0
      };
    }
    
    let created = 0;
    let errors = 0;
    
    console.log(chalk.gray(`    Processing ${sourceFiles.length} files...`));
    
    for (const sourceFile of sourceFiles) {
      try {
        const targetFileId = await this.uploadFile(sourceFile);
        
        if (targetFileId) {
          this.db.setIdMap('file', sourceFile.source_gid, targetFileId);
          created++;
          
          if (this.verbose) {
            const filename = this.getFilename(sourceFile.url) || sourceFile.alt || 'file';
            console.log(chalk.green(`      Created: ${filename}`));
          }
        }
      } catch (error) {
        errors++;
        if (this.verbose) {
          console.log(chalk.red(`      Failed to upload file: ${error.message}`));
        }
      }
    }
    
    console.log(chalk.green(`  ✓ Applied ${created} files`));
    if (errors > 0) {
      console.log(chalk.red(`    Errors: ${errors}`));
    }
    
    return {
      created,
      errors
    };
  }
  
  async uploadFile(sourceFile) {
    if (!sourceFile.url) {
      throw new Error('File has no URL to download from');
    }
    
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