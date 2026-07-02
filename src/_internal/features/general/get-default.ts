import { GetDefaultRequest, GetDefaultResponse } from '@/generated'

export default async (_: GetDefaultRequest): Promise<GetDefaultResponse> => {
  return { message: 'Server is up! ' + new Date().toISOString() }
}
