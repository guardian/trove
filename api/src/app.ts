import express, { type Express, type Request, type Response } from 'express';

export function createExpressApp(): Express {
	const app = express();
	app.get('/healthcheck', (_req: Request, res: Response) => {
		res.send('OK');
	});
	app.get('/api-key-test', (_req: Request, res: Response) => {
		res.send('OK');
	});
	return app;
}
