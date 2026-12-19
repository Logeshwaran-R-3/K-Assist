// K-Assist ops console runtime config. Local serve.mjs regenerates this from env
// (KASSIST_API_BASE_URL, KASSIST_COGNITO_BUSINESS_*); Amplify (T-AWS-07) injects the
// same shape. Empty apiBaseUrl = labelled demo mode. No Admin pool/login exists.
window.KASSIST_CONFIG = {
  apiBaseUrl: '',
  region: 'ap-south-1',
  cognito: {
    businessPoolId: '',
    businessClientId: '',
  },
};
