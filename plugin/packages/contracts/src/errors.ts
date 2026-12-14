import { enterpriseErrorStatuses } from './generated/enterprise-meta.gen.js'
import type { EnterpriseError, EnterpriseErrorCode } from './generated/types.gen.js'
import { zEnterpriseErrorResponse } from './generated/zod.gen.js'

export type { EnterpriseError, EnterpriseErrorCode }
export type EnterpriseErrorHttpStatus = typeof enterpriseErrorStatuses[EnterpriseErrorCode]

export function decodeEnterpriseError(value: unknown): EnterpriseError {
  return zEnterpriseErrorResponse.parse(value).error
}

export function enterpriseErrorHttpStatus(code: EnterpriseErrorCode): EnterpriseErrorHttpStatus {
  return enterpriseErrorStatuses[code]
}
