import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import chalk from 'chalk';
import { OutputFormatter } from '../utils/output.js';

const GET_FILES = `
  query GetFiles($first: Int!) {
    files(first: $first, sortKey: UPDATED_AT, reverse: true) {
      nodes {
        __typename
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

function formatFileSize(bytes) {
  if (!bytes) return '-';
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
}

function formatDate(dateString) {
  if (!dateString) return '-';
  const date = new Date(dateString);
  return date.toLocaleDateString() + ' ' + date.toLocaleTimeString();
}

function getFileType(file) {
  if (!file) return 'Unknown';
  
  // Use __typename if available
  if (file.__typename) {
    switch(file.__typename) {
      case 'MediaImage': return 'Image';
      case 'Video': return 'Video';
      case 'ExternalVideo': return 'ExtVideo';
      case 'GenericFile': return 'File';
      default: return file.__typename;
    }
  }
  
  // Fallback to property detection
  if (file.embedUrl || file.originUrl) return 'ExtVideo';
  if (file.image) return 'Image';
  if (file.sources) return 'Video';
  if (file.url && !file.image) return 'File';
  return 'Unknown';
}

function getFileUrl(file) {
  if (file.image?.url) return file.image.url;
  if (file.url) return file.url;
  if (file.sources?.[0]?.url) return file.sources[0].url;
  return null;
}

function getFileSize(file) {
  if (file.originalSource?.fileSize) return file.originalSource.fileSize;
  if (file.originalFileSize) return file.originalFileSize;
  if (file.sources?.[0]?.fileSize) return file.sources[0].fileSize;
  return null;
}

async function fetchFiles(client, shopName, limit = 25) {
  try {
    const response = await client.request(GET_FILES, {
      variables: { first: limit }
    });
    
    if (!response.data?.files?.nodes) {
      return [];
    }
    
    const nodes = response.data.files.nodes;
    const nullCount = nodes.filter(node => node === null).length;
    
    if (nullCount > 0) {
      console.log(chalk.yellow(`    Warning: Found ${nullCount} null file(s) in API response`));
    }
    
    return nodes; // Return all nodes including nulls to see the issue
  } catch (error) {
    console.error(chalk.red(`Error fetching files from ${shopName}: ${error.message}`));
    return [];
  }
}

async function listFiles(options) {
  const { sourceShop, targetShop } = await getShops(options);
  const limit = options.limit || 25;
  
  console.log(chalk.cyan('\nFetching recent files from shops...\n'));
  
  // Fetch from source shop
  const sourceClient = createShopifyClient(sourceShop);
  console.log(chalk.yellow(`Source Shop: ${sourceShop.name}`));
  const sourceFiles = await fetchFiles(sourceClient, sourceShop.name, limit);
  
  if (sourceFiles.length === 0) {
    console.log(chalk.gray('  No files found'));
  } else {
    console.log(chalk.gray(`  Found ${sourceFiles.length} files\n`));
    
    // Display source files
    console.log(chalk.gray('  #    ID                                          Type     Size        Alt Text                     Updated'));
    console.log(chalk.gray('  ' + '-'.repeat(106)));
    
    for (let i = 0; i < sourceFiles.length; i++) {
      const file = sourceFiles[i];
      if (!file || !file.id) continue; // Skip null/invalid files
      
      const num = String(i + 1).padEnd(4);
      // Show the actual type in the ID
      const idPrefix = file.__typename || 'Unknown';
      const idNum = file.id ? file.id.split('/').pop() : 'N/A';
      const id = `${idPrefix}/${idNum}`.substring(0, 40).padEnd(40);
      const type = getFileType(file).padEnd(8);
      const size = formatFileSize(getFileSize(file)).padEnd(10);
      const alt = (file.alt || '-').substring(0, 25).padEnd(25);
      const updated = formatDate(file.updatedAt);
      
      console.log(`  ${num} ${id}  ${type} ${size}  ${alt}  ${updated}`);
    }
  }
  
  console.log('');
  
  // Fetch from target shop
  const targetClient = createShopifyClient(targetShop);
  console.log(chalk.yellow(`Target Shop: ${targetShop.name}`));
  const targetFiles = await fetchFiles(targetClient, targetShop.name, limit);
  
  if (targetFiles.length === 0) {
    console.log(chalk.gray('  No files found'));
  } else {
    console.log(chalk.gray(`  Found ${targetFiles.length} files\n`));
    
    // Display target files
    console.log(chalk.gray('  #    ID                                          Type     Size        Alt Text                     Updated'));
    console.log(chalk.gray('  ' + '-'.repeat(106)));
    
    for (let i = 0; i < targetFiles.length; i++) {
      const file = targetFiles[i];
      if (!file || !file.id) continue; // Skip null/invalid files
      
      const num = String(i + 1).padEnd(4);
      // Show the actual type in the ID
      const idPrefix = file.__typename || 'Unknown';
      const idNum = file.id ? file.id.split('/').pop() : 'N/A';
      const id = `${idPrefix}/${idNum}`.substring(0, 40).padEnd(40);
      const type = getFileType(file).padEnd(8);
      const size = formatFileSize(getFileSize(file)).padEnd(10);
      const alt = (file.alt || '-').substring(0, 25).padEnd(25);
      const updated = formatDate(file.updatedAt);
      
      console.log(`  ${num} ${id}  ${type} ${size}  ${alt}  ${updated}`);
    }
  }
  
  // Check for null/empty files
  console.log('\n' + chalk.cyan('Checking for problematic files...'));
  
  const sourceProblems = [];
  const targetProblems = [];
  
  // Check source files
  for (let i = 0; i < sourceFiles.length; i++) {
    const file = sourceFiles[i];
    if (!file) {
      sourceProblems.push({ index: i + 1, issue: 'NULL file object' });
    } else if (!file.id) {
      sourceProblems.push({ index: i + 1, issue: 'Missing ID', alt: file.alt });
    } else if (file.__typename === 'ExternalVideo') {
      sourceProblems.push({ index: i + 1, issue: 'External video (not supported)', id: file.id, alt: file.alt });
    } else if (!getFileUrl(file)) {
      sourceProblems.push({ index: i + 1, issue: 'Missing URL', id: file.id, alt: file.alt });
    }
  }
  
  // Check target files  
  for (let i = 0; i < targetFiles.length; i++) {
    const file = targetFiles[i];
    if (!file) {
      targetProblems.push({ index: i + 1, issue: 'NULL file object' });
    } else if (!file.id) {
      targetProblems.push({ index: i + 1, issue: 'Missing ID', alt: file.alt });
    } else if (file.__typename === 'ExternalVideo') {
      targetProblems.push({ index: i + 1, issue: 'External video (not supported)', id: file.id, alt: file.alt });
    } else if (!getFileUrl(file)) {
      targetProblems.push({ index: i + 1, issue: 'Missing URL', id: file.id, alt: file.alt });
    }
  }
  
  if (sourceProblems.length > 0) {
    console.log(chalk.yellow(`  Source: ${sourceProblems.length} problematic files`));
    for (const problem of sourceProblems) {
      console.log(chalk.red(`    - File #${problem.index}: ${problem.issue}`));
      if (problem.id) console.log(chalk.gray(`      ID: ${problem.id}`));
      if (problem.alt) console.log(chalk.gray(`      Alt: ${problem.alt}`));
    }
  }
  
  if (targetProblems.length > 0) {
    console.log(chalk.yellow(`  Target: ${targetProblems.length} problematic files`));
    for (const problem of targetProblems) {
      console.log(chalk.red(`    - File #${problem.index}: ${problem.issue}`));
      if (problem.id) console.log(chalk.gray(`      ID: ${problem.id}`));
      if (problem.alt) console.log(chalk.gray(`      Alt: ${problem.alt}`));
    }
  }
  
  if (sourceProblems.length === 0 && targetProblems.length === 0) {
    console.log(chalk.green('  ✓ No problematic files found'));
  }
}

export function registerFileCommands(program) {
  const fileCmd = program
    .command('file')
    .description('Manage and inspect files');
  
  fileCmd
    .command('list')
    .description('List recent files from source and target shops')
    .option('-s, --source <shop>', 'Source shop name')
    .option('-t, --target <shop>', 'Target shop name')
    .option('-l, --limit <number>', 'Number of files to fetch (default: 25)', parseInt)
    .action(listFiles);
}