import { GetHealthRequest, GetHealthResponse } from '@/generated'

export default async (_: GetHealthRequest): Promise<GetHealthResponse> => {
  return { status: 'ok' }
}
