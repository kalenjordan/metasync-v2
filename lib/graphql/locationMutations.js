export const CREATE_LOCATION = `
  mutation LocationAdd($input: LocationAddInput!) {
    locationAdd(input: $input) {
      location {
        id
        name
        isActive
      }
      userErrors {
        field
        message
      }
    }
  }
`;