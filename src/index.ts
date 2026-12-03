import Resolver from '@forge/resolver';
import { probePlatform } from './server/bitbucket.ts';

const resolver = new Resolver();
resolver.define('probePlatform', ({ context }) => probePlatform(context));

export const handler = resolver.getDefinitions();
