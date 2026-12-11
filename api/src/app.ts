import { errors } from '@opensearch-project/opensearch';
import type { AOSSClient } from 'datastore/client';
import { isInputTooLong } from 'datastore/marengo';
import express, {
	type Express,
	type NextFunction,
	type Request,
	type Response,
} from 'express';
import { z } from 'zod';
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
import { requestId } from './middleware/requestId.ts';

export function createExpressApp(openSearchClient: AOSSClient): Express {
	const app = express();
	app.use(express.json());
	app.use(requestId);
	app.get('/healthcheck', (_req: Request, res: Response) => {
		res.send('OK');
	});

	app.post(
		'/similar-articles-by-article',
		async (req: Request, res: Response) => {
			console.log("Received '/similar-articles-by-article' request");
			const request = SimilarArticlesRequest.safeParse(req.body);
			if (!request.success) {
				res.status(400).json({ error: z.prettifyError(request.error) });
				return;
			}

			try {
				const results = await findSimilarArticles(
					openSearchClient,
					request.data,
				);
				console.log('Found similar articles');
				res.json({ results });
			} catch (error) {
				if (error instanceof ArticleNotFoundError) {
					res.status(404).json({ error: error.message });
					return;
				}
				if (error instanceof MissingEmbeddingError) {
					res.status(422).json({ error: error.message });
					return;
				}
				throw error;
			}
		},
	);

	app.post('/similar-articles-by-text', async (req: Request, res: Response) => {
		console.log("Received '/similar-articles-by-text' request");
		const request = SimilarArticlesByTextRequest.safeParse(req.body);
		if (!request.success) {
			res.status(400).json({ error: z.prettifyError(request.error) });
			return;
		}

		try {
			const results = await findSimilarArticlesByText(
				openSearchClient,
				request.data,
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
	});

	app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
		const errorId = crypto.randomUUID();
		console.error(`Unhandled error (id: ${errorId})`, {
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
				.json({ error: `Request to datastore timed out. Id: ${errorId}` });
			return;
		}
		res.status(500).json({ error: `Internal server error. Id: ${errorId}` });
	});
	return app;
}
