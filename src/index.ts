import Resolver from '@forge/resolver';
import { createBitbucketSource } from './server/bitbucket.ts';
import { scanRelease } from './server/snapshot.ts';

const resolver = new Resolver();
resolver.define('scan', ({ context, payload }) => scanRelease(createBitbucketSource(context), payload?.showValues === true));

export const handler = resolver.getDefinitions();
