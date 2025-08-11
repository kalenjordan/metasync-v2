import chalk from 'chalk';

export class MetaobjectsMapper {
  constructor(database, targetClient) {
    this.db = database;
    this.targetClient = targetClient;
  }

  async mapMetaobjects(verbose = false) {
    console.log(chalk.cyan('  Mapping metaobjects from target store...'));
    
    // First get all metaobject types from source
    const sourceTypes = this.db.db.prepare(`
      SELECT type, COUNT(*) as count FROM source_metaobjects
      GROUP BY type
    `).all();
    
    if (sourceTypes.length === 0) {
      console.log(chalk.gray('    No metaobject types found in source'));
      return { mapped: 0 };
    }
    
    // Calculate total source metaobjects
    const totalSourceMetaobjects = sourceTypes.reduce((sum, t) => sum + t.count, 0);
    console.log(chalk.gray(`    Found ${sourceTypes.length} types with ${totalSourceMetaobjects} total metaobjects in source`));
    
    let totalMapped = 0;
    let typesProcessed = 0;
    
    // Map each metaobject type
    for (const { type, count } of sourceTypes) {
      typesProcessed++;
      if (verbose) {
        console.log(chalk.gray(`    Processing type ${typesProcessed}/${sourceTypes.length}: ${type} (${count} items)`));
      }
      const typeMapped = await this.mapMetaobjectType(type, verbose);
      totalMapped += typeMapped;
    }
    
    console.log(chalk.green(`    ✓ Mapped ${totalMapped} metaobjects from target store`));
    if (totalMapped === 0 && totalSourceMetaobjects > 0) {
      console.log(chalk.yellow(`    Warning: No matches found despite ${totalSourceMetaobjects} source metaobjects`));
    }
    
    return { mapped: totalMapped };
  }
  
  async mapMetaobjectType(type, verbose = false) {
    const query = `
      query GetMetaobjects($type: String!, $first: Int!, $after: String) {
        metaobjects(type: $type, first: $first, after: $after) {
          edges {
            node {
              id
              handle
              type
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;
    
    // Count source metaobjects of this type
    const sourceCount = this.db.db.prepare(`
      SELECT COUNT(*) as count FROM source_metaobjects WHERE type = ?
    `).get(type).count;
    
    let cursor = null;
    let hasNextPage = true;
    let typeMapped = 0;
    let targetFound = 0;
    let pageCount = 0;
    
    process.stdout.write(chalk.gray(`\r    Mapping ${type} metaobjects (${sourceCount} in source)...`));
    
    while (hasNextPage) {
      try {
        pageCount++;
        process.stdout.write(chalk.gray(`\r    Mapping ${type}: page ${pageCount}, found ${targetFound} in target, mapped ${typeMapped}/${sourceCount}`));
        
        const response = await this.targetClient.request(query, {
          variables: { type, first: 250, after: cursor }
        });
        
        const { edges, pageInfo } = response.data.metaobjects;
        targetFound += edges.length;
        
        for (const edge of edges) {
          const metaobject = edge.node;
          
          if (!metaobject.handle) {
            continue; // Skip metaobjects without handles
          }
          
          // Check if we have a source metaobject with this type and handle
          const sourceMetaobject = this.db.db.prepare(`
            SELECT source_gid FROM source_metaobjects WHERE type = ? AND handle = ?
          `).get(type, metaobject.handle);
          
          if (sourceMetaobject) {
            // Create or update the ID mapping
            // Use type:handle as aux_key for better identification
            const auxKey = `${type}:${metaobject.handle}`;
            this.db.setIdMap('metaobject', sourceMetaobject.source_gid, metaobject.id, metaobject.handle, auxKey);
            typeMapped++;
            
            if (verbose) {
              console.log(chalk.gray(`\n      Mapped: ${type}:${metaobject.handle}`));
            }
          }
        }
        
        hasNextPage = pageInfo.hasNextPage;
        cursor = pageInfo.endCursor;
      } catch (error) {
        process.stdout.clearLine(0);
        process.stdout.cursorTo(0);
        console.log(chalk.yellow(`    Warning: Could not load ${type} metaobjects: ${error.message}`));
        break;
      }
    }
    
    process.stdout.clearLine(0);
    process.stdout.cursorTo(0);
    
    if (typeMapped > 0) {
      console.log(chalk.gray(`    ${type}: mapped ${typeMapped}/${sourceCount} (${targetFound} found in target)`));
    } else if (targetFound > 0) {
      console.log(chalk.yellow(`    ${type}: no matches (${sourceCount} in source, ${targetFound} in target)`));
    } else if (sourceCount > 0) {
      console.log(chalk.gray(`    ${type}: none found in target (${sourceCount} in source)`));
    }
    
    return typeMapped;
  }
}