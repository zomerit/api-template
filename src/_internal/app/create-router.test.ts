import { beforeEach, describe, expect, it, vi } from 'vitest'

import express from 'express'
import request from 'supertest'

const state = vi.hoisted(() => ({
  throwError: null as unknown,
  logged: { warn: [] as unknown[][], error: [] as unknown[][] },
  reported: [] as unknown[][],
}))
vi.mock('@/generated', () => ({
  HttpStatus: {
    BAD_REQUEST: 400,
    NOT_FOUND: 404,
    INTERNAL_SERVER_ERROR: 500,
    FORBIDDEN: 403,
    SERVICE_UNAVAILABLE: 503,
  },
  handlers: {
    uploadFile: async () => {
      throw state.throwError
    },
  },
}))
vi.mock('./logger', () => ({
  logger: {
    debug: vi.fn(),
    warn: (...args: unknown[]) => state.logged.warn.push(args),
    error: (...args: unknown[]) => state.logged.error.push(args),
  },
}))
vi.mock('./monitor-reporter', () => ({
  reportServerError: (...args: unknown[]) => state.reported.push(args),
}))

import { ServiceOffError } from '@internal/features/services/errors'
import { ListQueryError } from '@internal/utils/list-query'
import { createRouter } from './create-router'

const openapi = {
  openapi: '3.0.0',
  info: { title: 't', version: '1' },
  paths: { '/files/uploads': { post: { operationId: 'uploadFile', responses: {} } } },
}

const app = express().use(createRouter(openapi as never))

beforeEach(() => {
  state.logged = { warn: [], error: [] }
  state.reported = []
})

describe('createRouter error handling', () => {
  it('answers a ServiceOffError from a handler with 409 service_off, logged as a warning', async () => {
    state.throwError = new ServiceOffError('files', 'saveFile')

    const res = await request(app).post('/files/uploads')

    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      code: 'service_off',
      service: 'files',
      message: expect.stringContaining('Files is off for this project'),
    })
    expect(state.logged.warn).toHaveLength(1)
    expect(state.logged.error).toHaveLength(0)
    expect(state.reported).toHaveLength(0)
  })

  it('answers a ListQueryError with 400 and its message, without reporting it', async () => {
    state.throwError = new ListQueryError("This list cannot be sorted by 'secret'")

    const res = await request(app).post('/files/uploads')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ code: 'invalid_list_query', message: "This list cannot be sorted by 'secret'" })
    expect(state.reported).toHaveLength(0)
  })

  it('still answers any other thrown error with 500 and reports it', async () => {
    state.throwError = new Error('boom')

    const res = await request(app).post('/files/uploads')

    expect(res.status).toBe(500)
    expect(res.text).toBe('Internal server error')
    expect(state.logged.error).toHaveLength(1)
    expect(state.reported).toHaveLength(1)
  })
})
