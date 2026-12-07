import { createExpressApp } from './app.ts';

const PORT = 3000;

createExpressApp().listen(PORT, () => {
	console.log(`Local dev API listening on port ${PORT}`);
});
