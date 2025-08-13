export class GraphQLBuilder {
  static paginationFragment() {
    return `
      pageInfo {
        hasNextPage
        endCursor
      }
    `;
  }
  
  static metafieldsFragment(first = 20) {
    return `
      metafields(first: ${first}) {
        edges {
          node {
            namespace
            key
            type
            value
            updatedAt
          }
        }
      }
    `;
  }
  
  static buildQuery(name, args, fields) {
    const argString = Object.entries(args)
      .map(([key, type]) => `$${key}: ${type}`)
      .join(', ');
    
    return `
      query ${name}(${argString}) {
        ${fields}
      }
    `;
  }
  
  static buildMutation(name, args, fields) {
    const argString = Object.entries(args)
      .map(([key, type]) => `$${key}: ${type}`)
      .join(', ');
    
    return `
      mutation ${name}(${argString}) {
        ${fields}
      }
    `;
  }
  
  static buildBatchMutation(operationName, mutationName, count, responseFields) {
    const mutations = [];
    const args = [];
    
    for (let i = 0; i < count; i++) {
      args.push(`$input${i}: ${mutationName}Input!`);
      mutations.push(`
        item${i}: ${mutationName}(input: $input${i}) {
          ${responseFields}
        }
      `);
    }
    
    return `
      mutation ${operationName}(${args.join(', ')}) {
        ${mutations.join('\n')}
      }
    `;
  }
  
  static userErrorsFragment() {
    return `
      userErrors {
        field
        message
      }
    `;
  }
}