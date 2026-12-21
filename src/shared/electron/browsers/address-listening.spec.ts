import { loopbackEndpoint } from './address-listening';

describe('loopbackEndpoint', () => {
  it('readsAddressesOnThisComputer_withTheSchemesPortWhenNoneIsNamed', () => {
    expect(loopbackEndpoint('http://localhost:5173/')).toEqual({ host: 'localhost', port: 5173 });
    expect(loopbackEndpoint('http://127.0.0.1/')).toEqual({ host: '127.0.0.1', port: 80 });
    expect(loopbackEndpoint('https://[::1]/')).toEqual({ host: '::1', port: 443 });
  });

  it('refusesEverywhereElse', () => {
    expect(loopbackEndpoint('http://example.com:5173/')).toBeUndefined();
    expect(loopbackEndpoint('http://192.168.1.4:5173/')).toBeUndefined();
    expect(loopbackEndpoint('http://localhost.example.com/')).toBeUndefined();
    expect(loopbackEndpoint('ftp://localhost/')).toBeUndefined();
    expect(loopbackEndpoint(undefined)).toBeUndefined();
  });
});
