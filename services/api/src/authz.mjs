// Re-export shim: canonical chassis module lives in the Lambda layer
// (services/api/layer/nodejs/node_modules/kassist-chassis/authz.mjs, T-AWS-06).
export * from '../layer/nodejs/node_modules/kassist-chassis/authz.mjs';
