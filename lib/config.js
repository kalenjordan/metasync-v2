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

function mergeShops(globalShops, localShops) {
  if (!localShops || localShops.length === 0) {
    return [...globalShops];
  }

  const mergedShops = [...globalShops];
  
  for (const localShop of localShops) {
    const existingIndex = mergedShops.findIndex(shop => shop.name === localShop.name);
    if (existingIndex >= 0) {
      mergedShops[existingIndex] = { ...mergedShops[existingIndex], ...localShop };
    } else {
      mergedShops.push(localShop);
    }
  }
  
  return mergedShops;
}

function applyDefaultShopSetting(shops, shopName, settingKey) {
  if (!shopName) return;
  
  shops.forEach(shop => {
    if (shop.name !== shopName) {
      delete shop[settingKey];
    }
  });
  
  const targetShop = shops.find(shop => shop.name === shopName);
  if (targetShop) {
    targetShop[settingKey] = true;
  }
}

function applyDefaultSettings(shops, localConfig) {
  if (!localConfig.defaultSource && !localConfig.defaultTarget) return;
  
  applyDefaultShopSetting(shops, localConfig.defaultSource, 'defaultSource');
  applyDefaultShopSetting(shops, localConfig.defaultTarget, 'defaultTarget');
}

export async function readConfig() {
  const globalConfigPath = getConfigPath();
  const localConfigPath = getLocalConfigPath();
  
  const globalConfig = await readConfigFile(globalConfigPath);
  const localConfig = await readConfigFile(localConfigPath);
  
  if (!globalConfig && !localConfig) {
    return { shops: [] };
  }
  
  if (!globalConfig) return localConfig;
  if (!localConfig) return globalConfig;
  
  const mergedShops = mergeShops(globalConfig.shops, localConfig.shops);
  applyDefaultSettings(mergedShops, localConfig);
  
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