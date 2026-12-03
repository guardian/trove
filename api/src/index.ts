import serverless from 'serverless-http';
import { createExpressApp } from './app.ts';

// serverless-http rather than @codegenie/serverless-express,
// which breaks request body parsing after async middleware.
// See https://github.com/CodeGenieApp/serverless-express/issues/693
export const handler = serverless(createExpressApp());
