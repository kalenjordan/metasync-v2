import chalk from 'chalk';
import { readConfig } from '../config.js';

export async function getShops(options) {
  const config = await readConfig();
  
  if (!config.shops || config.shops.length === 0) {
    console.error(chalk.red('No shops configured'));
    console.log(chalk.gray('Use "metasync add-shop" to configure shops first.'));
    process.exit(1);
  }
  
  // Find source shop - use default if not specified
  let sourceShop;
  if (options.source) {
    sourceShop = config.shops.find(s => s.name === options.source);
    if (!sourceShop) {
      console.error(chalk.red(`Source shop "${options.source}" not found`));
      process.exit(1);
    }
  } else {
    sourceShop = config.shops.find(s => s.defaultSource);
    if (!sourceShop) {
      console.error(chalk.red('No source shop specified and no default source configured'));
      console.log(chalk.gray('Use -s to specify a source shop or set defaultSource: true in config'));
      process.exit(1);
    }
  }
  
  // Find target shop - use default if not specified
  let targetShop;
  if (options.target) {
    targetShop = config.shops.find(s => s.name === options.target);
    if (!targetShop) {
      console.error(chalk.red(`Target shop "${options.target}" not found`));
      process.exit(1);
    }
  } else {
    targetShop = config.shops.find(s => s.defaultTarget);
    if (!targetShop) {
      console.error(chalk.red('No target shop specified and no default target configured'));
      console.log(chalk.gray('Use -t to specify a target shop or set defaultTarget: true in config'));
      process.exit(1);
    }
  }
  
  return { sourceShop, targetShop, config };
}