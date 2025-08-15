import chalk from 'chalk';
import { handleError, SyncError } from '../utils/error-handler.js';

const GET_FILES_BY_ALT = `
  query GetFilesByAlt($query: String!, $first: Int!) {
    files(first: $first, query: $query) {
      edges {
        node {
          ... on MediaImage {
            id
            alt
            image {
              url
            }
          }
          ... on GenericFile {
            id
            alt
            url
          }
          ... on Video {
            id
            alt
            sources {
              url
            }
          }
        }
      }
    }
  }
`;

const GET_FILES_BY_URL = `
  query GetFilesByUrl($first: Int!, $after: String) {
    files(first: $first, after: $after) {
      edges {
        node {
          ... on MediaImage {
            id
            alt
            image {
              url
              originalSrc
            }
          }
          ... on GenericFile {
            id
            alt
            url
          }
          ... on Video {
            id
            alt
            sources {
              url
            }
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

export class FilesMapper {
  constructor(database, targetClient, options = {}) {
    this.db = database;
    this.targetClient = targetClient;
    this.verbose = options.verbose || false;
  }
  
  async map() {
    const sourceFiles = this.db.db.prepare(`
      SELECT source_gid, url, alt, mime_type
      FROM source_files
      WHERE owner_type = 'SHOP'
    `).all();
    
    if (!sourceFiles || sourceFiles.length === 0) {
      if (this.verbose) {
        console.log(chalk.gray('  No files to map'));
      }
      return { mapped: 0 };
    }
    
    let mapped = 0;
    let failed = 0;
    const targetFileCache = new Map();
    
    if (this.verbose) {
      console.log(chalk.gray(`    Building target file cache...`));
    }
    
    await this.buildTargetFileCache(targetFileCache);
    
    if (this.verbose) {
      console.log(chalk.gray(`    Found ${targetFileCache.size} files in target store`));
    }
    
    for (const sourceFile of sourceFiles) {
      try {
        const targetGid = await this.findTargetFile(sourceFile, targetFileCache);
        
        if (targetGid) {
          this.db.setIdMap('file', sourceFile.source_gid, targetGid);
          mapped++;
          
          if (this.verbose) {
            console.log(chalk.gray(`      Mapped: ${this.getFilename(sourceFile.url)} → ${targetGid}`));
          }
        } else {
          if (this.verbose) {
            console.log(chalk.yellow(`      No match found for: ${this.getFilename(sourceFile.url)}`));
          }
        }
      } catch (error) {
        failed++;
        if (this.verbose) {
          console.log(chalk.red(`      Failed to map file: ${error.message}`));
        }
      }
    }
    
    console.log(chalk.green(`  ✓ Mapped ${mapped} files`));
    if (failed > 0) {
      console.log(chalk.yellow(`    Failed: ${failed}`));
    }
    
    return {
      mapped,
      failed
    };
  }
  
  async buildTargetFileCache(cache) {
    let hasNextPage = true;
    let cursor = null;
    
    while (hasNextPage) {
      try {
        const response = await this.targetClient.request(GET_FILES_BY_URL, {
          variables: {
            first: 250,
            after: cursor
          }
        });
        
        for (const edge of response.data.files.edges) {
          const file = edge.node;
          const urls = this.extractUrls(file);
          const filename = this.getFilename(urls[0]);
          
          if (filename) {
            cache.set(filename.toLowerCase(), {
              id: file.id,
              alt: file.alt,
              urls: urls
            });
          }
          
          if (file.alt) {
            const altKey = `alt:${file.alt.toLowerCase()}`;
            if (!cache.has(altKey)) {
              cache.set(altKey, {
                id: file.id,
                alt: file.alt,
                urls: urls
              });
            }
          }
        }
        
        hasNextPage = response.data.files.pageInfo.hasNextPage;
        cursor = response.data.files.pageInfo.endCursor;
      } catch (error) {
        if (this.verbose) {
          console.log(chalk.yellow(`      Warning: Could not fetch target files: ${error.message}`));
        }
        break;
      }
    }
  }
  
  async findTargetFile(sourceFile, cache) {
    const sourceFilename = this.getFilename(sourceFile.url);
    
    if (sourceFilename) {
      const filenameMatch = cache.get(sourceFilename.toLowerCase());
      if (filenameMatch) {
        return filenameMatch.id;
      }
    }
    
    if (sourceFile.alt) {
      const altMatch = cache.get(`alt:${sourceFile.alt.toLowerCase()}`);
      if (altMatch) {
        return altMatch.id;
      }
    }
    
    return null;
  }
  
  extractUrls(file) {
    const urls = [];
    
    if (file.__typename === 'MediaImage' && file.image) {
      if (file.image.url) urls.push(file.image.url);
      if (file.image.originalSrc) urls.push(file.image.originalSrc);
    } else if (file.__typename === 'GenericFile' && file.url) {
      urls.push(file.url);
    } else if (file.__typename === 'Video' && file.sources) {
      file.sources.forEach(source => {
        if (source.url) urls.push(source.url);
      });
    }
    
    return urls;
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
      
      filename = filename.replace(/_v\d+/, '');
      
      return filename;
    } catch (error) {
      return null;
    }
  }
}