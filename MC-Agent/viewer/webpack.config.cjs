'use strict';

const path = require('path');
const webpack = require('webpack');

const blockedIndexFiles = ['blocksB2J', 'blocksJ2B', 'blockMappings', 'steve', 'recipes'];

module.exports = {
  entry: path.resolve(__dirname, 'agentcam-client.cjs'),
  mode: 'production',
  devtool: false,
  output: {
    path: path.resolve(__dirname, '../public/agentcam'),
    filename: 'agentcam.js'
  },
  resolve: {
    fallback: { zlib: false }
  },
  plugins: [
    new webpack.ProvidePlugin({ process: 'process/browser' }),
    new webpack.ProvidePlugin({ Buffer: ['buffer', 'Buffer'] }),
    new webpack.NormalModuleReplacementPlugin(
      /viewer[\\/]lib[\\/]utils/,
      path.resolve(__dirname, '../node_modules/prismarine-viewer/viewer/lib/utils.web.js')
    )
  ],
  externals: [
    function trimMinecraftData({ context, request }, callback) {
      if (context && context.includes('minecraft-data') && request && request.endsWith('.json')) {
        const fileName = request.split('/').pop().replace('.json', '');
        if (blockedIndexFiles.includes(fileName)) {
          callback(null, '[]');
          return;
        }
      }
      callback();
    }
  ]
};
