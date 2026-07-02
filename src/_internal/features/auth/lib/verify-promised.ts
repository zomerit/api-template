import { default as jsonwebtoken } from 'jsonwebtoken'
import { promisify } from 'util'

export const verifyPromised = promisify(jsonwebtoken.verify.bind(jsonwebtoken))
