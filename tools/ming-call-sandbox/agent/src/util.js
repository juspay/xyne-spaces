export const log = (...args) => console.log(new Date().toISOString().slice(11, 23), ...args);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
