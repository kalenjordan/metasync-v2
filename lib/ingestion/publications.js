import chalk from 'chalk';
import { IngestionBase } from '../base/ingestion-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';

const GET_PUBLICATIONS = `
  query GetPublications($first: Int!, $after: String) {
    publications(first: $first, after: $after) {
      pageInfo {
        hasNextPage
        endCursor
      }
      edges {
        node {
          id
          name
          autoPublish
          supportsFuturePublishing
          catalog {
            id
            title
          }
        }
      }
    }
  }
`;

export class PublicationsIngestion extends IngestionBase {
  constructor(sourceClient, database) {
    super(sourceClient, database, 'publications');
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    if (fresh) {
      this.clearCursor();
    }
    
    const cursor = this.getCursor();
    
    if (cursor && verbose) {
      OutputFormatter.gray(`  Resuming from cursor`);
    }
    
    let hasNextPage = true;
    let currentCursor = cursor;
    let totalIngested = 0;
    const pageSize = 250; // Publications are typically few, use max page size
    
    while (hasNextPage && (limit === null || totalIngested < limit)) {
      const currentPageSize = limit !== null ? Math.min(pageSize, limit - totalIngested) : pageSize;
      
      try {
        // Ensure first is always a valid integer
        const firstValue = Math.floor(Number(currentPageSize) || 250);
        if (isNaN(firstValue) || firstValue < 1 || firstValue > 250) {
          throw new Error(`Invalid page size: ${currentPageSize} -> ${firstValue}`);
        }
        
        const variables = {
          first: firstValue,
          after: currentCursor || null
        };
        
        const response = await this.sourceClient.request(GET_PUBLICATIONS, { variables });
        
        const publications = response.data.publications;
        
        if (!publications || !publications.edges || publications.edges.length === 0) {
          break;
        }
        
        for (const edge of publications.edges) {
          const publication = edge.node;
          
          this.db.db.prepare(`
            INSERT OR REPLACE INTO source_publications (
              source_gid,
              name,
              auto_publish,
              supports_future_publishing,
              json
            ) VALUES (?, ?, ?, ?, ?)
          `).run(
            publication.id,
            publication.name,
            publication.autoPublish ? 1 : 0,
            publication.supportsFuturePublishing ? 1 : 0,
            JSON.stringify(publication)
          );
          
          totalIngested++;
        }
        
        hasNextPage = publications.pageInfo.hasNextPage;
        currentCursor = publications.pageInfo.endCursor;
        
        this.saveCursor(currentCursor);
        
        if (verbose) {
          console.log(chalk.gray(`  Ingested ${totalIngested} publications`));
        }
        
      } catch (error) {
        console.error(chalk.red('Error fetching publications:'), error.message);
        throw error;
      }
    }
    
    if (verbose) {
      console.log(chalk.green(`  Total publications ingested: ${totalIngested}`));
    }
    
    return totalIngested;
  }
}