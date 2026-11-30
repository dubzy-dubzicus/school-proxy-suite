// Netlify Function: API Info
// Deployed at /.netlify/functions/api/*

exports.handler = async (event, context) => {
  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    },
    body: JSON.stringify({
      name: 'School Proxy Suite',
      version: '1.0.0',
      platform: 'netlify',
      services: ['github', 'discord', 'geforcenow'],
      endpoints: {
        github: '/proxy/github/*',
        discord: '/proxy/discord/*',
        geforceNow: '/proxy/geforcenow/*'
      }
    })
  };
};