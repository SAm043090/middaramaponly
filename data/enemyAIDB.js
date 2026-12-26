// Browser ES-module wrapper for Chapter 1 Enemy AI Database (mirrors enemyAIDB.json)
const resp = await fetch(new URL('./enemyAIDB.json', import.meta.url));
export const ENEMY_AI_DB = await resp.json();
