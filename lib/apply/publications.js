import chalk from 'chalk';
import { ApplyBase } from '../base/apply-base.js';
import { OutputFormatter } from '../utils/output.js';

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
        }
      }
    }
  }
`;

export class PublicationsApply extends ApplyBase {
  constructor(database, targetClient, options = {}) {
    super(database, targetClient, 'publications');
    this.publicationMapping = new Map();
  }
  
  async apply(verbose = false) {
    if (verbose) {
      console.log(chalk.gray('  Building publication mappings...'));
    }
    
    // Get source publications from database
    const sourcePublications = this.db.db.prepare(`
      SELECT * FROM source_publications
    `).all();
    
    if (sourcePublications.length === 0) {
      if (verbose) {
        console.log(chalk.gray('  No publications to map'));
      }
      return 0;
    }
    
    // Get target publications
    const targetPublications = await this.fetchTargetPublications();
    
    // Create mapping by name
    const targetPublicationsByName = new Map();
    for (const pub of targetPublications) {
      targetPublicationsByName.set(pub.name, pub);
    }
    
    let mappedCount = 0;
    
    for (const sourcePub of sourcePublications) {
      const sourceData = JSON.parse(sourcePub.json);
      const targetPub = targetPublicationsByName.get(sourcePub.name);
      
      if (targetPub) {
        // Store mapping in database
        this.db.db.prepare(`
          INSERT OR REPLACE INTO id_maps (
            resource_type,
            source_gid,
            target_gid,
            handle
          ) VALUES (?, ?, ?, ?)
        `).run('publication', sourcePub.source_gid, targetPub.id, sourcePub.name);
        
        // Store in memory for quick access
        this.publicationMapping.set(sourcePub.source_gid, targetPub.id);
        
        mappedCount++;
        
        if (verbose) {
          console.log(chalk.gray(`    Mapped: ${sourcePub.name}`));
        }
      } else {
        if (verbose) {
          console.log(chalk.yellow(`    No match for publication: ${sourcePub.name}`));
        }
      }
    }
    
    if (verbose) {
      console.log(chalk.green(`  Mapped ${mappedCount}/${sourcePublications.length} publications`));
    }
    
    return mappedCount;
  }
  
  async fetchTargetPublications() {
    const publications = [];
    let hasNextPage = true;
    let cursor = null;
    
    while (hasNextPage) {
      try {
        const response = await this.targetClient.request(GET_PUBLICATIONS, {
          variables: {
            first: 250,
            after: cursor
          }
        });
        
        const data = response.data.publications;
        
        if (data && data.edges) {
          for (const edge of data.edges) {
            publications.push(edge.node);
          }
        }
        
        hasNextPage = data?.pageInfo?.hasNextPage || false;
        cursor = data?.pageInfo?.endCursor || null;
        
      } catch (error) {
        console.error(chalk.red('Error fetching target publications:'), error.message);
        throw error;
      }
    }
    
    return publications;
  }
  
  getPublicationMapping() {
    if (this.publicationMapping.size === 0) {
      // Load from database if not in memory
      const mappings = this.db.db.prepare(`
        SELECT source_gid, target_gid FROM id_maps 
        WHERE resource_type = 'publication'
      `).all();
      
      for (const mapping of mappings) {
        this.publicationMapping.set(mapping.source_gid, mapping.target_gid);
      }
    }
    
    return this.publicationMapping;
  }
}