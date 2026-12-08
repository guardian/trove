import { errors } from '@opensearch-project/opensearch';
import type { Client } from '@opensearch-project/opensearch';
import { ArticleV1 } from 'datastore/article';
import { articleIndices } from 'datastore/indices';
import express, {
	type Express,
	type NextFunction,
	type Request,
	type Response,
} from 'express';

const toArticleResponse = (id: string, article: ArticleV1) => ({
	id,
	headline: article.headline.value,
});

type AOSSClientGet = Pick<Client, 'get'>;

export function createExpressApp(openSearchClient: AOSSClientGet): Express {
	const app = express();
	app.get('/healthcheck', (_req: Request, res: Response) => {
		res.send('OK');
	});

	app.get(
		'/articles/*articleId',
		// Express 5 wildcards capture the path segments as an array
		async (req: Request<{ articleId: string[] }>, res: Response) => {
			const articleId = req.params.articleId.join('/');

			try {
				const { body } = await openSearchClient.get({
					index: articleIndices.v1.name,
					id: articleId,
				});
				res.json(toArticleResponse(articleId, ArticleV1.parse(body._source)));
			} catch (error) {
				if (error instanceof errors.ResponseError && error.statusCode === 404) {
					res.status(404).json({ error: 'Article not found' });
					return;
				}
				throw error;
			}
		},
	);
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
