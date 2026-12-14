import type { NextFunction, Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import { z } from 'zod';

export function validateRequestBody<T extends z.ZodType>(schema: T) {
	return (
		req: Request<ParamsDictionary, unknown, z.infer<T>>,
		res: Response,
		next: NextFunction,
	) => {
		try {
			req.body = schema.parse(req.body);
			next();
		} catch (error) {
			if (error instanceof z.ZodError) {
				res.status(400).json({ error: z.prettifyError(error) });
				return;
			}
			next(error);
		}
	};
}
