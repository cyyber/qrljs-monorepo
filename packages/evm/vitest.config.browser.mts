import { configDefaults, defineConfig, mergeConfig } from 'vitest/config'
import baseConfig from '../../config/vitest.config.browser.mts'

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      exclude: [
        ...configDefaults.exclude,
        // The QRVM tests use Node.js builtins and run in the node environment.
        'test/qrl/**/*.spec.ts',
      ],
    },
  }),
)
