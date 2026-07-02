export interface TokenHeader {
  kid: string
  alg: string
}

export interface Claim {
  first_name: string
  last_name: string
  token_use: string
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
