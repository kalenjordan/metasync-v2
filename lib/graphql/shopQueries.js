export const GET_LOCATIONS = `
  query GetLocations($first: Int!, $query: String) {
    locations(first: $first, query: $query) {
      edges {
        node {
          id
          name
          isActive
          fulfillsOnlineOrders
        }
      }
    }
  }
`;

export const GET_LOCATION = `
  query GetLocation($id: ID!) {
    location(id: $id) {
      id
      name
      isActive
      fulfillsOnlineOrders
    }
  }
`;