import 'reflect-metadata'

import type { NestApplicationOptions } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'

import { countHttpRequest } from './modules/health/http-metrics'
import { AppModule } from './app.module'

export async function createApp(options?: NestApplicationOptions) {
  const app = await NestFactory.create(AppModule, options)
  app.use(countHttpRequest)
  return app
}
