import { GetVersionRequest, GetVersionResponse } from '@/generated'
import { getBuildInfo } from '@internal/app/get-build-info'

export default async (_: GetVersionRequest): Promise<GetVersionResponse> => {
  const { version, buildDate, commit } = getBuildInfo()
  return {
    version,
    buildDate,
    commit,
  }
}
