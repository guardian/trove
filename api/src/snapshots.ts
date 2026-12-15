import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GetObjectCommand, NoSuchKey, S3Client } from '@aws-sdk/client-s3';

/** The body of a static demo snapshot, e.g. `map.json`, or undefined if there isn't one. */
export type GetSnapshot = (name: string) => Promise<string | undefined>;

export const s3Snapshots =
	(bucket: string, client = new S3Client()): GetSnapshot =>
	async (name) => {
		try {
			const object = await client.send(
				new GetObjectCommand({ Bucket: bucket, Key: name }),
			);
			return await object.Body?.transformToString();
		} catch (error) {
			if (error instanceof NoSuchKey) {
				return undefined;
			}
			throw error;
		}
	};

export const fileSnapshots =
	(dir: string): GetSnapshot =>
	async (name) => {
		try {
			return await readFile(join(dir, name), 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return undefined;
			}
			throw error;
		}
	};
