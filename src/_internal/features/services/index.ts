/**
 * The services plugin (RFC 0127). `src/services.json` lists the services this app uses; Sapilon
 * is its only writer. Plugin code calls `requireService('files', 'saveFile')`, which throws
 * `ServiceOffError` while the service is off.
 */
export {
  SERVICE_KEYS,
  activeServices,
  isLegacyServices,
  isServiceOn,
  loadServices,
  parseServices,
  requireService,
  resetServices,
  type ServiceKey,
} from './load-services'
export { ServiceOffError, ServicesConfigError, serviceName } from './errors'
