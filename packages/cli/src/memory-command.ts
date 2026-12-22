import { proposeLesson, recallLessons, type Vault } from '@brain/core';
import { type ParsedArgs, stringFlag } from './args.js';

export async function memoryCommand(vault: Vault, args: ParsedArgs): Promise<string> {
  const project = stringFlag(args, 'project');
  if (!project) throw new Error('Specify --project with the absolute working directory.');
  if (args.positionals[1] === 'propose') {
    for (const name of ['enhance', 'supersede', 'distinct']) {
      if (args.flags[name] === true) throw new Error(`Specify a lesson reference for --${name}`);
    }
    const result = await proposeLesson(
      vault,
      project,
      {
        title: stringFlag(args, 'title') ?? '',
        lesson: stringFlag(args, 'lesson') ?? '',
        source: stringFlag(args, 'source') ?? '',
        evidence: stringFlag(args, 'evidence') ?? '',
      },
      {
        enhance: stringFlag(args, 'enhance'),
        supersede: stringFlag(args, 'supersede'),
        distinct: stringFlag(args, 'distinct'),
      },
    );
    return JSON.stringify(result);
  }
  if (args.positionals[1] === 'recall') {
    const query = stringFlag(args, 'query');
    if (!query?.trim()) throw new Error('Specify --query to find approved lessons.');
    return JSON.stringify(await recallLessons(vault, project, query));
  }
  throw new Error('Use memory propose or memory recall.');
}
