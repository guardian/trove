import { randomUUID } from 'node:crypto';
import { errors } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import express, {
	type Express,
	type NextFunction,
	type Request,
	type Response,
} from 'express';
import { createLogger } from 'shared/logger';
import { z } from 'zod';
import {
	ArticleNotFoundError,
	findSimilarArticles,
	MissingEmbeddingError,
	SimilarArticlesRequest,
} from './controllers/similarArticlesByArticle.ts';
import { getLogger } from './logger.ts';
import { requestId } from './middleware/requestId.ts';
import { requestLogger } from './middleware/requestLogger.ts';

export function createExpressApp(openSearchClient: AOSSClient): Express {
	const app = express();
	app.use(requestId);
	app.use(requestLogger);
	app.use(express.json());
	app.use(requestId);
	app.get('/healthcheck', (_req: Request, res: Response) => {
		res.send('OK');
	});

	app.post(
		'/similar-articles-by-article',
		async (req: Request, res: Response) => {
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
				const results = await findSimilarArticles(
					openSearchClient,
					request.data,
				);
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
		res.status(500).json({ error: `Internal server error. Id: ${id}` });
	});
	return app;
}
