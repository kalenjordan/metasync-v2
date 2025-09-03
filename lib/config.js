import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import yaml from 'js-yaml';

const CONFIG_FILENAME = 'metasync.yaml';
const LOCAL_CONFIG_FILENAME = '.metasync.yaml';

export function getConfigPath() {
  return path.join(os.homedir(), CONFIG_FILENAME);
}

export function getLocalConfigPath() {
  return path.join(process.cwd(), LOCAL_CONFIG_FILENAME);
}

async function readConfigFile(filePath) {
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const config = yaml.load(content);
    
    if (Array.isArray(config)) {
      return { shops: config };
    }
    
    return config || { shops: [] };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

export async function readConfig() {
  const globalConfigPath = getConfigPath();
  const localConfigPath = getLocalConfigPath();
  
  // Read global config
  const globalConfig = await readConfigFile(globalConfigPath);
  
  // Read local config
  const localConfig = await readConfigFile(localConfigPath);
  
  // If no configs found, return empty
  if (!globalConfig && !localConfig) {
    return { shops: [] };
  }
  
  // If only one config exists, return it
  if (!globalConfig) return localConfig;
  if (!localConfig) return globalConfig;
  
  // Merge configs - local takes precedence for defaults
  const mergedShops = [...globalConfig.shops];
  
  if (localConfig.shops && localConfig.shops.length > 0) {
    for (const localShop of localConfig.shops) {
      const existingIndex = mergedShops.findIndex(shop => shop.name === localShop.name);
      if (existingIndex >= 0) {
        // Merge shop configs, local overrides global
        mergedShops[existingIndex] = { ...mergedShops[existingIndex], ...localShop };
      } else {
        // Add new shop from local config
        mergedShops.push(localShop);
      }
    }
  }
  
  // Handle default source/target from local config
  if (localConfig.defaultSource || localConfig.defaultTarget) {
    // Clear existing defaults if local config specifies new ones
    if (localConfig.defaultSource) {
      mergedShops.forEach(shop => {
        if (shop.name !== localConfig.defaultSource) {
          delete shop.defaultSource;
        }
      });
      // Set the default source
      const defaultSourceShop = mergedShops.find(shop => shop.name === localConfig.defaultSource);
      if (defaultSourceShop) {
        defaultSourceShop.defaultSource = true;
      }
    }
    
    if (localConfig.defaultTarget) {
      mergedShops.forEach(shop => {
        if (shop.name !== localConfig.defaultTarget) {
          delete shop.defaultTarget;
        }
      });
      // Set the default target
      const defaultTargetShop = mergedShops.find(shop => shop.name === localConfig.defaultTarget);
      if (defaultTargetShop) {
        defaultTargetShop.defaultTarget = true;
      }
    }
  }
  
  return {
    ...globalConfig,
    ...localConfig,
    shops: mergedShops
  };
}

export async function writeConfig(config) {
  const configPath = getConfigPath();
  
  let dataToWrite = config;
  if (config.shops && Object.keys(config).length === 1) {
    dataToWrite = config.shops;
  }
  
  const yamlStr = yaml.dump(dataToWrite, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    sortKeys: false
  });
  
  await fs.writeFile(configPath, yamlStr, 'utf8');
}

export async function getShop(name) {
  const config = await readConfig();
  return config.shops?.find(s => s.name === name);
}

export async function shopExists(name) {
  const config = await readConfig();
  return config.shops?.some(s => s.name === name) || false;
}