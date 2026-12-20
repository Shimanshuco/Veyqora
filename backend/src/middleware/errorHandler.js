export function errorHandler(error, _request, response, _next) {
  if (error?.code === 11000) {
    return response.status(409).json({
      error: {
        message: error.keyPattern?.email || error.keyValue?.email
          ? 'An account with this email already exists.'
          : 'A record with the same unique key already exists.',
      },
    });
  }

  if (error?.type === 'entity.parse.failed') {
    return response.status(400).json({
      error: { message: 'Request body must contain valid JSON.' },
    });
  }

  if (!error.statusCode || error.statusCode >= 500) {
    console.error(error);
  }
  response.status(error.statusCode ?? 500).json({
    error: {
      message: error.statusCode ? error.message : 'Internal server error',
    },
  });
}
