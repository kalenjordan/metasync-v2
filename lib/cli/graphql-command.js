import chalk from 'chalk';
import { createShopifyClient } from '../shopify.js';
import { getShops } from './utils.js';
import fs from 'fs/promises';

export function addGraphQLCommand(program) {
  program
    .command('graphql [query]')
    .alias('gql')
    .description('Run a GraphQL query against a shop')
    .option('-s, --source <shop>', 'source shop to query')
    .option('-t, --target <shop>', 'target shop to query (default uses source)')
    .option('-f, --file <path>', 'read query from file')
    .option('-v, --variables <json>', 'query variables as JSON string or @filepath')
    .option('--raw', 'output raw JSON response')
    .addHelpText('after', `
Examples:
  # Simple query
  $ ./cli.js graphql 'query { shop { name } }' -s demo-source
  
  # Query with inline variables (use double quotes and escape $ and ")
  $ ./cli.js graphql "query GetProduct(\\$id: ID!) { product(id: \\$id) { title } }" -s demo-source -v "{\\"id\\":\\"gid://shopify/Product/123\\"}"
  
  # Query with variables from file (easier for complex JSON)
  $ echo '{"id":"gid://shopify/Product/123"}' > vars.json
  $ ./cli.js graphql 'query GetProduct($id: ID!) { product(id: $id) { title } }' -s demo-source -v @vars.json
  
  # Mutation with inline variables
  $ ./cli.js graphql "mutation CreatePage(\\$page: PageCreateInput!) { pageCreate(page: \\$page) { page { id } } }" -s demo-target -v "{\\"page\\":{\\"handle\\":\\"test\\",\\"title\\":\\"Test Page\\",\\"body\\":\\"Content\\"}}"
  
  # Mutation with variables from file (recommended for complex data)
  $ echo '{"page":{"handle":"test","title":"Test Page","body":"Content"}}' > page.json
  $ ./cli.js graphql 'mutation CreatePage($page: PageCreateInput!) { pageCreate(page: $page) { page { id } } }' -s demo-target -v @page.json
`)
    .action(async (query, options) => {
      try {
        // Determine which shop to query
        const { sourceShop, targetShop } = await getShops(options);
        const shop = options.target ? targetShop : sourceShop;
        
        console.log(chalk.cyan(`\nQuerying shop: ${shop.name}\n`));
        
        // Get the query
        let graphqlQuery = query;
        if (options.file) {
          graphqlQuery = await fs.readFile(options.file, 'utf8');
        } else if (!graphqlQuery) {
          // Read from stdin if no query provided
          console.log(chalk.gray('Enter GraphQL query (Ctrl+D when done):'));
          const chunks = [];
          for await (const chunk of process.stdin) {
            chunks.push(chunk);
          }
          graphqlQuery = chunks.join('');
        }
        
        if (!graphqlQuery.trim()) {
          console.error(chalk.red('No query provided'));
          process.exit(1);
        }
        
        // Parse variables if provided
        let variables = {};
        if (options.variables) {
          try {
            // Support both reading from file and direct JSON
            if (options.variables.startsWith('@')) {
              // Read from file if starts with @
              const filePath = options.variables.slice(1);
              const fileContent = await fs.readFile(filePath, 'utf8');
              variables = JSON.parse(fileContent);
            } else {
              variables = JSON.parse(options.variables);
            }
          } catch (error) {
            console.error(chalk.red('Invalid JSON in variables:'), error.message);
            process.exit(1);
          }
        }
        
        // Execute the query - wrap variables if they exist
        const client = createShopifyClient(shop);
        const requestOptions = Object.keys(variables).length > 0 ? { variables } : {};
        const response = await client.request(graphqlQuery, requestOptions);
        
        // Output the response
        if (options.raw) {
          console.log(JSON.stringify(response, null, 2));
        } else {
          // Pretty print the response
          console.log(chalk.green('Response:'));
          console.log(JSON.stringify(response.data, null, 2));
          
          if (response.extensions?.cost) {
            console.log(chalk.gray('\nQuery cost:'));
            console.log(chalk.gray(`  Requested: ${response.extensions.cost.requestedQueryCost}`));
            console.log(chalk.gray(`  Actual: ${response.extensions.cost.actualQueryCost}`));
            console.log(chalk.gray(`  Throttle status: ${response.extensions.cost.throttleStatus.currentlyAvailable}/${response.extensions.cost.throttleStatus.maximumAvailable}`));
          }
        }
        
      } catch (error) {
        console.error(chalk.red('Error:'), error.message);
        if (Array.isArray(error.errors)) {
          console.error(chalk.red('GraphQL Errors:'));
          error.errors.forEach(err => {
            console.error(chalk.red(`  - ${err.message}`));
          });
        }
        process.exit(1);
      }
    });
}