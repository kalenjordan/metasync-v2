import chalk from 'chalk';
import { readConfig } from '../config.js';

// Generate a consistent hex color based on a string
export function getStoreColor(storeName) {
  let hash = 0;
  for (let i = 0; i < storeName.length; i++) {
    hash = storeName.charCodeAt(i) + ((hash << 5) - hash);
  }
  
  // Use the hash to generate HSL values for better color control
  const hue = Math.abs(hash) % 360;
  const saturation = 35 + (Math.abs(hash >> 8) % 30); // 35-65% saturation for muted colors
  const lightness = 45 + (Math.abs(hash >> 16) % 20);  // 45-65% lightness for good readability
  
  // Convert HSL to RGB
  const h = hue / 360;
  const s = saturation / 100;
  const l = lightness / 100;
  
  let r, g, b;
  
  if (s === 0) {
    r = g = b = l; // achromatic
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  
  // Convert to hex
  const toHex = x => {
    const hex = Math.round(x * 255).toString(16);
    return hex.length === 1 ? '0' + hex : hex;
  };
  
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

// Format shop pair display with optional prefix
export function formatShopPair(sourceShop, targetShop, prefix = '') {
  const sourceColor = chalk.hex(getStoreColor(sourceShop.name));
  const targetColor = chalk.hex(getStoreColor(targetShop.name));
  
  const shopDisplay = `${sourceColor(sourceShop.name)} → ${targetColor(targetShop.name)}`;
  
  if (prefix) {
    return `${prefix}: ${shopDisplay}`;
  }
  return shopDisplay;
}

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