import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import yaml from 'js-yaml';

const CONFIG_FILENAME = 'metasync.yaml';

export function getConfigPath() {
  return path.join(os.homedir(), CONFIG_FILENAME);
}

export async function readConfig() {
  const configPath = getConfigPath();
  
  try {
    const content = await fs.readFile(configPath, 'utf8');
    const config = yaml.load(content);
    
    if (Array.isArray(config)) {
      return { shops: config };
    }
    
    return config || { shops: [] };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { shops: [] };
    }
    throw error;
  }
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