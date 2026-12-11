import { randomUUID } from 'node:crypto';
import { errors } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { articleIndices } from 'datastore/indices';
import express, {
	type Express,
	type NextFunction,
	type Request,
	type Response,
} from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import { isInputTooLong } from 'shared/marengo';
import { createLogger } from 'shared/logger';
import {
	ArticleNotFoundError,
	findSimilarArticles,
	MissingEmbeddingError,
	SimilarArticlesRequest,
} from './controllers/similarArticlesByArticle.ts';
import {
	findSimilarArticlesByText,
	SimilarArticlesByTextRequest,
} from './controllers/similarArticlesByText.ts';
import { validateRequestBody } from './middleware/validateRequestBody.ts';
import { getLogger } from './logger.ts';
import { requestId } from './middleware/requestId.ts';
import { requestLogger } from './middleware/requestLogger.ts';
import { z } from 'zod';

export function createExpressApp(
	openSearchClient: AOSSClient,
	demoDir?: string,
): Express {
	const app = express();
	app.use(requestId);
	app.use(requestLogger);
	app.use(express.json());
	app.use(requestId);
	// Temporary PoC UI
	if (demoDir) {
		app.use(
			'/demo',
			(_req: Request, _res: Response, next: NextFunction) => {
				// Serverless OpenSearch scales down when idle, so start waking it before the first search.
				// Not awaited, so the page isn't held up by a cold start.
				openSearchClient
					.search({ index: articleIndices.v1.name, body: { size: 0 } })
					.catch((error: unknown) => {
						console.warn('OpenSearch warm-up failed', error);
					});
				next();
			},
			express.static(demoDir),
		);
	}
	app.get('/healthcheck', (_req: Request, res: Response) => {
		res.send('OK');
	});

	app.post(
		'/similar-articles-by-article',
		validateRequestBody(SimilarArticlesRequest),
		async (
			req: Request<ParamsDictionary, unknown, SimilarArticlesRequest>,
			res: Response,
		) => {
			const logger = getLogger();
			const request = SimilarArticlesRequest.safeParse(req.body);
			if (!request.success) {
				res.status(400).json({ error: z.prettifyError(request.error) });
				return;
			}
			const { articleId, k, searchFields } = request.data;
			logger.log({
				message: 'Finding similar articles',
				articleId,
				k,
				searchFields,
			});
			try {
				const results = await findSimilarArticles(openSearchClient, req.body);
				console.log('Found similar articles');
				res.json({ results });
			} catch (error) {
				if (error instanceof ArticleNotFoundError) {
					logger.warn({ message: error.message, articleId });
					res.status(404).json({ error: error.message });
					return;
				}
				if (error instanceof MissingEmbeddingError) {
					logger.warn({ message: error.message, articleId, searchFields });
					res.status(422).json({ error: error.message });
					return;
				}
				throw error;
			}
		},
	);

	app.post(
		'/similar-articles-by-text',
		validateRequestBody(SimilarArticlesByTextRequest),
		async (
			req: Request<ParamsDictionary, unknown, SimilarArticlesByTextRequest>,
			res: Response,
		) => {
			console.log("Received '/similar-articles-by-text' request");

			try {
				const results = await findSimilarArticlesByText(
					openSearchClient,
					req.body,
				);
				console.log('Found similar articles');
				res.json({ results });
			} catch (error) {
				if (isInputTooLong(error)) {
					res.status(400).json({ error: 'Text is too long to embed' });
					return;
				}
				throw error;
			}
		},
	);

	// Falls back to a fresh id and logger so the error handler cannot itself throw
	app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
		const id = res.locals.requestId ?? randomUUID();
		const logger = res.locals.logger ?? createLogger({ requestId: id });
		logger.error({
			message: 'Unhandled error',
			method: req.method,
			path: req.path,
			error,
		});
		/** A response is already in flight, so let Express abort the connection
		 * @see https://expressjs.com/en/5x/guide/error-handling/#the-default-error-handler
		 */
		if (res.headersSent) {
			next(error);
			return;
		}
		// Raised by express.json() for malformed request bodies
		if (error instanceof SyntaxError && 'body' in error) {
			res.status(400).json({ error: 'Invalid JSON body' });
			return;
		}
		if (
			error instanceof Error &&
			'type' in error &&
			error.type === 'entity.too.large'
		) {
			res.status(413).json({ error: 'Request body too large' });
			return;
		}
		if (error instanceof errors.TimeoutError) {
			res
				.status(504)
				.json({ error: `Request to datastore timed out. Id: ${id}` });
			return;
		}
		// OpenSearch Serverless rejects requests with a 503 while it scales up from zero, so clients can retry
		if (error instanceof errors.ResponseError && error.statusCode === 503) {
			res.status(503).json({ error: `Datastore is warming up. Id: ${id}` });
			return;
		}
		res.status(500).json({ error: `Internal server error. Id: ${id}` });
	});
	return app;
}
