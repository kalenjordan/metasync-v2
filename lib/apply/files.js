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
    return this.standardApply(async () => {
      // Get source files that haven't been synced yet
      const allSourceFiles = this.db.db.prepare(`
        SELECT sf.source_gid, sf.url, sf.alt, sf.mime_type, sf.size, sf.json
        FROM source_files sf
        LEFT JOIN id_maps im ON sf.source_gid = im.source_gid 
          AND im.resource_type = 'file'
        WHERE im.target_gid IS NULL
      `).all();
      
      if (!allSourceFiles || allSourceFiles.length === 0) {
        return { created: 0, updated: 0 };
      }
      
      // Show initial progress indicator for non-verbose mode
      const totalFiles = allSourceFiles.length;
      if (!verbose && totalFiles > 0) {
        this.showInitialProgress(verbose);
      }
      
      let created = 0;
      let updated = 0;
      let processedCount = 0;
      
      // Process files in batches of 10
      const batchSize = 10;
      for (let i = 0; i < allSourceFiles.length; i += batchSize) {
        const batch = allSourceFiles.slice(i, Math.min(i + batchSize, allSourceFiles.length));
        processedCount = Math.min(i + batchSize, totalFiles);
        
        // Update progress indicator for non-verbose mode
        if (!verbose && totalFiles > 0) {
          this.updateProgress(processedCount, totalFiles, verbose);
        }
        
        if (verbose) {
          console.log(chalk.gray(`    Processing batch ${Math.floor(i / batchSize) + 1} (${batch.length} files)...`));
        }
        
        // Prepare batch input for direct URL upload
        const batchInput = [];
        for (const sourceFile of batch) {
          // Check if file has required data
          if (!sourceFile.url) {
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
          
          const filename = this.getFilename(sourceFile.url) || `file_${randomBytes(8).toString('hex')}`;
          const mimeType = sourceFile.mime_type || 'application/octet-stream';
          
          batchInput.push({
            sourceFile,
            input: {
              alt: sourceFile.alt || null,
              contentType: this.getContentType(mimeType),
              originalSource: sourceFile.url,
              filename: filename
            }
          });
        }
        
        try {
          // Try batch upload with direct URLs
          const createResponse = await this.targetClient.request(CREATE_FILE, {
            variables: {
              files: batchInput.map(item => item.input)
            }
          });
          
          if (createResponse.data.fileCreate.userErrors.length > 0) {
            const error = createResponse.data.fileCreate.userErrors[0];
            
            // If batch fails, fall back to individual uploads
            if (verbose) {
              console.log(chalk.yellow(`      Batch upload failed: ${error.message}, falling back to individual uploads`));
            }
            
            // Process files individually
            for (const item of batchInput) {
              try {
                const targetFileId = await this.uploadFile(item.sourceFile);
                
                if (targetFileId) {
                  this.db.setIdMap('file', item.sourceFile.source_gid, targetFileId);
                  created++;
                  
                  if (verbose) {
                    const filename = this.getFilename(item.sourceFile.url) || item.sourceFile.alt || 'file';
                    console.log(chalk.green(`      Created: ${filename}`));
                  }
                }
              } catch (error) {
                // Log error but continue with other files
                if (verbose) {
                  console.log(chalk.red(`      Failed to upload: ${error.message}`));
                }
              }
            }
          } else {
            // Batch succeeded, save mappings
            const createdFiles = createResponse.data.fileCreate.files;
            
            for (let j = 0; j < createdFiles.length; j++) {
              const createdFile = createdFiles[j];
              const sourceFile = batchInput[j].sourceFile;
              
              if (createdFile && createdFile.id) {
                this.db.setIdMap('file', sourceFile.source_gid, createdFile.id);
                created++;
                
                if (verbose) {
                  const filename = this.getFilename(sourceFile.url) || sourceFile.alt || 'file';
                  console.log(chalk.green(`      Created: ${filename}`));
                }
              }
            }
          }
        } catch (error) {
          // If batch fails completely, fall back to individual uploads
          if (verbose) {
            console.log(chalk.yellow(`      Batch processing failed: ${error.message}, processing individually`));
          }
          
          for (const item of batchInput) {
            try {
              const targetFileId = await this.uploadFile(item.sourceFile);
              
              if (targetFileId) {
                this.db.setIdMap('file', item.sourceFile.source_gid, targetFileId);
                created++;
                
                if (verbose) {
                  const filename = this.getFilename(item.sourceFile.url) || item.sourceFile.alt || 'file';
                  console.log(chalk.green(`      Created: ${filename}`));
                }
              }
            } catch (error) {
              // Log error but continue with other files
              if (verbose) {
                console.log(chalk.red(`      Failed to upload: ${error.message}`));
              }
            }
          }
        }
        
        // Add a small delay between batches
        if (i + batchSize < allSourceFiles.length) {
          await this.delay(500);
        }
      }
      
      // Clear progress indicator before showing results
      if (!verbose && totalFiles > 0) {
        this.clearProgress(verbose);
      }
      
      return { created, updated };
    }, { verbose });
  }
  
  async uploadFile(sourceFile) {
    
    const fileData = JSON.parse(sourceFile.json || '{}');
    const filename = this.getFilename(sourceFile.url) || `file_${randomBytes(8).toString('hex')}`;
    const mimeType = sourceFile.mime_type || 'application/octet-stream';
    
    // First try direct URL upload (simpler and faster)
    try {
      const fileCreateInput = {
        alt: sourceFile.alt || null,
        contentType: this.getContentType(mimeType),
        originalSource: sourceFile.url,
        filename: filename
      };
      
      const createResponse = await this.targetClient.request(CREATE_FILE, {
        variables: {
          files: [fileCreateInput]
        }
      });
      
      if (createResponse.data.fileCreate.userErrors.length > 0) {
        const error = createResponse.data.fileCreate.userErrors[0];
        // If the error is about the URL, fall back to staged upload
        if (error.message.includes('URL') || error.message.includes('source')) {
          throw new Error(`Direct URL upload failed: ${error.message}`);
        }
        throw new Error(`File creation failed: ${error.message}`);
      }
      
      const createdFile = createResponse.data.fileCreate.files[0];
      return createdFile.id;
      
    } catch (directUploadError) {
      // If direct URL upload fails, fall back to staged upload
      console.log(chalk.yellow(`      Direct URL upload failed, falling back to staged upload...`));
      
      const tempPath = join(tmpdir(), filename);
      
      try {
        await this.downloadFile(sourceFile.url, tempPath);
        
        const fileSize = sourceFile.size || 0;
        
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
  
  async delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}