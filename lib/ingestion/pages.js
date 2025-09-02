import { IngestionBase } from '../base/ingestion-base.js';
import { OutputFormatter } from '../utils/output.js';
import { GraphQLBuilder } from '../utils/graphql-builder.js';
import { ReferenceExtractor } from './reference-extractor.js';
import { formatSyncMessage } from '../utils/date-formatter.js';
import chalk from 'chalk';

const GET_PAGES_QUERY = `
  query GetPages($first: Int!, $after: String) {
    pages(first: $first, after: $after) {
      ${GraphQLBuilder.paginationFragment()}
      edges {
        node {
          id
          handle
          title
          body
          bodySummary
          templateSuffix
          publishedAt
          createdAt
          updatedAt
          ${GraphQLBuilder.metafieldsFragment(100)}
        }
      }
    }
  }
`;

export class PagesIngestion extends IngestionBase {
  constructor(sourceClient, database, options = {}) {
    super(sourceClient, database, 'pages');
    this.options = options;
    this.referenceExtractor = new ReferenceExtractor(database);
  }
  
  async ingest(verbose = false, limit = null, fresh = false) {
    const cursor = fresh ? null : this.getCursor();
    
    if (cursor && !fresh && verbose) {
      OutputFormatter.gray(`  Resuming from cursor: ${cursor}`);
    }
    
    // Pages don't support time-based filtering, use standard pagination
    return await this.paginatedFetch(
      GET_PAGES_QUERY,
      { first: 50 },
      'data.pages',
      this.processPage.bind(this),
      {
        verbose,
        limit
      }
    );
  }
  
  async processPage(page) {
    const stmt = this.db.db.prepare(`
      INSERT OR REPLACE INTO source_pages 
      (source_gid, handle, title, body, template_suffix, published_at, updated_at, json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      page.id,
      page.handle,
      page.title,
      page.body || '',
      page.templateSuffix || null,
      page.publishedAt || null,
      page.updatedAt,
      JSON.stringify(page)
    );
    
    // Extract and save references from metafields
    if (page.metafields?.edges?.length > 0) {
      const references = [];
      for (const { node: metafield } of page.metafields.edges) {
        const metafieldRefs = await this.referenceExtractor.extractFromMetafield(page.id, metafield);
        references.push(...metafieldRefs);
      }
      if (references.length > 0) {
        await this.referenceExtractor.saveReferences(references);
      }
    }
    
    return { created: true };
  }
  
}