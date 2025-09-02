import chalk from 'chalk';

export const REQUIRED_SCOPES = [
  'write_products',
  'read_products',
  'write_themes',
  'read_themes',
  'write_theme_code',
  'write_online_store_navigation',
  'read_online_store_navigation',
  'write_metaobject_definitions',
  'read_metaobject_definitions',
  'write_metaobjects',
  'read_metaobjects',
  'write_online_store_pages',
  'read_online_store_pages',
  'write_product_listings',
  'read_product_listings',
  'write_publications',
  'read_publications',
  'write_locations',
  'read_locations',
  'write_inventory',
  'read_inventory',
  'write_files',
  'read_files',
  'write_shipping',
  'read_shipping'
];

export function getReadScopes() {
  return REQUIRED_SCOPES.filter(scope => scope.startsWith('read_'));
}

export function getWriteScopes() {
  return REQUIRED_SCOPES.filter(scope => scope.startsWith('write_'));
}

export function getCommaSeparatedScopes() {
  return REQUIRED_SCOPES.join(', ');
}

export function displayScopes() {
  console.log(chalk.bold('\nRequired API Scopes:\n'));
  console.log(chalk.gray('Shops must have these scopes for Metasync to function properly\n'));
  
  console.log(chalk.cyan('Read Scopes:'));
  getReadScopes().forEach(scope => {
    console.log(`  ${chalk.green('✓')} ${scope}`);
  });
  
  console.log();
  console.log(chalk.cyan('Write Scopes:'));
  getWriteScopes().forEach(scope => {
    console.log(`  ${chalk.green('✓')} ${scope}`);
  });
  
  console.log();
  console.log(chalk.gray('To add these scopes, update your app configuration in the Shopify Partner Dashboard'));
  console.log(chalk.gray('or request them when installing a custom app.\n'));
  console.log(chalk.yellow('Comma-separated list for easy copying:'));
  console.log(getCommaSeparatedScopes());
  console.log();
}

export function displayScopesHint(context = 'shop') {
  console.log();
  console.log(chalk.yellow('⚠️  Important: Ensure this shop has the required API scopes:'));
  
  if (context === 'target') {
    console.log(chalk.gray('As a target shop, it needs write permissions to receive data.'));
  } else if (context === 'source') {
    console.log(chalk.gray('As a source shop, it needs read permissions to provide data.'));
  }
  
  console.log(chalk.gray(`Run ${chalk.cyan('metasync shop scopes')} to see all required scopes.`));
  console.log(chalk.gray(`Quick reference: ${REQUIRED_SCOPES.length} scopes needed (${getReadScopes().length} read, ${getWriteScopes().length} write)`));
}