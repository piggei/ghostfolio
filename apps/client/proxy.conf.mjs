// Nx provides the active configuration of the dev server, e.g. development-de
const configuration = process.env.NX_TASK_TARGET_CONFIGURATION;
const languageCode = configuration?.startsWith('development-')
  ? configuration.slice('development-'.length)
  : 'en';

const proxyOptions = { secure: false, target: 'http://0.0.0.0:3333' };

export default {
  '/.well-known': proxyOptions,
  '/admin/queues': proxyOptions,
  '/api': proxyOptions,
  '/assets': proxyOptions,
  '/mcp': proxyOptions,
  '/oauth/authorize': {
    ...proxyOptions,
    // The API redirects to the localized page in production only
    bypass: (request, response) => {
      response.writeHead(302, { Location: `/${languageCode}${request.url}` });
      response.end();

      return request.url;
    }
  }
};
