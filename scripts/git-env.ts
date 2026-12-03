export function gitEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && !/^GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)$/.test(key)) delete env[key];
  }
  return { ...env, GIT_NO_REPLACE_OBJECTS: '1' } as NodeJS.ProcessEnv;
}
