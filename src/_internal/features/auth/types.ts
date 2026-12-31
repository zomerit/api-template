export interface TokenHeader {
  kid: string
  alg: string
}

export interface Claim {
  first_name?: string
  last_name?: string
  /** The standard name claims (OpenID Connect Core §5.1); `first_name` / `last_name` win when both are there. */
  given_name?: string
  family_name?: string
  /** The full name. All a pool that asks for one name has (RFC 0156), so it counts only without the parts above. */
  name?: string
  /** Cognito's id/access mark. */
  token_use?: string
  /** Keycloak's id/access mark (`ID` / `Bearer`). */
  typ?: string
  aud: string | string[]
  auth_time: number
  iss: string
  sub: string
  exp: number
  username: string
  client_id: string
  email: string
}

export interface PublicKey {
  alg: string
  e: string
  kid: string
  kty: string
  n: string
  use: string
}

export interface PublicKeyMeta {
  instance: PublicKey
  pem: string
}

export interface PublicKeys {
  keys: PublicKey[]
}

export interface MapOfKidToPublicKey {
  [key: string]: PublicKeyMeta
}
