module.exports = {
  apps: [
    {
      name: 'ontap-ntmk',
      cwd: __dirname,
      script: './server.js',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
        AUTO_CRAWL_ENABLED: 'false',
      },
    },
  ],
};
