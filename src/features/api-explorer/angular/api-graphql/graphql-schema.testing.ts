/**
 * An introspection response for a small schema: a query root with a user lookup, a mutation root, an
 * input type, an enum, and one of the schema's own types, which is left out.
 */
export const INTROSPECTION: unknown = {
  data: {
    __schema: {
      queryType: { name: 'Query' },
      mutationType: { name: 'Mutation' },
      subscriptionType: null,
      types: [
        {
          kind: 'OBJECT',
          name: 'User',
          description: 'Someone',
          fields: [
            {
              name: 'id',
              description: '',
              args: [],
              type: { kind: 'NON_NULL', name: null, ofType: { kind: 'SCALAR', name: 'ID' } },
            },
            {
              name: 'friends',
              description: 'Who they know',
              args: [{ name: 'first', description: '', type: { kind: 'SCALAR', name: 'Int' } }],
              type: {
                kind: 'NON_NULL',
                name: null,
                ofType: {
                  kind: 'LIST',
                  name: null,
                  ofType: {
                    kind: 'NON_NULL',
                    name: null,
                    ofType: { kind: 'OBJECT', name: 'User' },
                  },
                },
              },
            },
          ],
          inputFields: null,
          enumValues: null,
        },
        {
          kind: 'OBJECT',
          name: 'Query',
          description: '',
          fields: [
            {
              name: 'user',
              description: 'Finds a user',
              args: [
                {
                  name: 'id',
                  description: 'Their id',
                  type: { kind: 'NON_NULL', name: null, ofType: { kind: 'SCALAR', name: 'ID' } },
                },
              ],
              type: { kind: 'OBJECT', name: 'User' },
            },
          ],
        },
        {
          kind: 'OBJECT',
          name: 'Mutation',
          fields: [
            {
              name: 'rename',
              args: [{ name: 'input', type: { kind: 'INPUT_OBJECT', name: 'RenameInput' } }],
              type: { kind: 'OBJECT', name: 'User' },
            },
          ],
        },
        {
          kind: 'INPUT_OBJECT',
          name: 'RenameInput',
          inputFields: [{ name: 'name', type: { kind: 'SCALAR', name: 'String' } }],
        },
        { kind: 'ENUM', name: 'Role', enumValues: [{ name: 'ADMIN' }, { name: 'GUEST' }] },
        { kind: 'OBJECT', name: '__Type', fields: [] },
      ],
    },
  },
};
