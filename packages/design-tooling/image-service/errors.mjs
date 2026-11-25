// Named errors of the image-service port. An adapter raises one of these and nothing else for a
// service-side failure, so the `assets` command can tell the cases apart.

export class ImageServiceError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The key is not in the environment. Raised before any request. */
export class ServiceKeyMissing extends ImageServiceError {}

/** No answer: connection refused, DNS failure, or the deadline passed. */
export class ServiceUnreachable extends ImageServiceError {}

/** The service answered with a status outside 2xx. `status` is an integer. */
export class ServiceRefused extends ImageServiceError {
  constructor(message, { status } = {}) {
    super(message);
    this.status = status;
  }
}

/** A 2xx answer whose body does not have the shape the service's models describe. */
export class ServiceResponseInvalid extends ImageServiceError {}

/** The bytes downloaded do not hash to the sha256 the service reported. */
export class ChecksumMismatch extends ImageServiceError {}
