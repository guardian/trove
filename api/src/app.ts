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

/** Omits the embeddings, and headlineAndStandfirst which only exists to be embedded. */
const toArticleResponse = (id: string, article: ArticleV1) => ({
	id,
	headline: article.headline.value,
	standfirst: article.standfirst?.value,
	bodyTextPreview: article.bodyTextPreview?.value,
	byline: article.byline,
	articleType: article.articleType,
	sectionId: article.sectionId,
	pillarId: article.pillarId,
	toneTagIds: article.toneTagIds,
	keywordTagIds: article.keywordTagIds,
	wordCount: article.wordCount,
	webPublicationDate: article.webPublicationDate,
	firstPublicationDate: article.firstPublicationDate,
});

export function createExpressApp(
	openSearchClient: Pick<Client, 'get'>,
): Express {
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
	app.use(
		// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Express identifies error handlers by their four parameters
		(error: unknown, req: Request, res: Response, _next: NextFunction) => {
			const errorId = crypto.randomUUID();
			console.error(`Unhandled error (id: ${errorId})`, {
				method: req.method,
				path: req.path,
				error,
			});
			res.status(500).json({ error: `Internal server error. Id: ${errorId}` });
		},
	);
	return app;
}
