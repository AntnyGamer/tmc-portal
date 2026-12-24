'use strict';

// Keep HTTP status defaults explicit while sharing the error construction.
function httpError(message,status=400){return Object.assign(new Error(message),{status});}
function unavailableError(message,status=503){return httpError(message,status);}
module.exports={httpError,unavailableError};
