const AddressModel = require("../models/address.model");
const UserModel = require("../models/users.model");

const ApiError = require("../utils/apiError");
const ApiFeatures = require("../utils/apiFeatures");

const getAddressesService = async (query, userId) => {
  const existingUser = await UserModel.exists({ _id: userId });
  if (!existingUser) {
    throw new ApiError(404, "User not found. Please check the provided ID.");
  }

  const apiFeatures = new ApiFeatures(AddressModel.find(), query);

  apiFeatures
    .filter({ user: userId })
    .paginate(await AddressModel.countDocuments(apiFeatures.filters))
    .sort()
    .limitFields()
    .populate([{ path: "user", select: "name email role" }]);

  const { totalResults, totalPages } = apiFeatures.paginatedResults;

  // Check if the requested page number is valid
  if (apiFeatures.page > totalPages && totalResults > 0) {
    throw new ApiError(
      400,
      "Invalid page number. The requested page exceeds the total number of pages.",
    );
  }

  const addresses = await apiFeatures.query;

  return {
    addresses,
    paginatedResults: apiFeatures.paginatedResults,
  };
};

const addNewAddressService = async (addressData) => {
  const { user: userId, isDefault, ...otherData } = addressData;

  // Validate user
  if (!userId) {
    throw new ApiError(400, "User ID is required to add a new address.");
  }

  const existingUser = await UserModel.exists({ _id: userId });

  if (!existingUser) {
    throw new ApiError(404, "User not found. Please check the provided ID.");
  }

  // Check for duplicate title for the same user
  if (
    await AddressModel.exists({
      title: addressData.title,
      user: userId,
    })
  ) {
    throw new ApiError(
      400,
      "An address with this title already exists for this user.",
    );
  }

  // Check if user already has a default address
  const existingDefault = await AddressModel.exists({
    user: userId,
    isDefault: true,
  });

  // First address or explicitly selected as default
  const shouldBeDefault = !existingDefault || isDefault === true;

  if (shouldBeDefault && existingDefault) {
    await AddressModel.updateMany(
      { user: userId, isDefault: true },
      { $set: { isDefault: false } },
    );
  }

  const address = await AddressModel.create({
    ...otherData,
    user: userId,
    isDefault: shouldBeDefault,
  });

  return address;
};

const updateAddressService = async (addressId, addressData) => {
  const session = await AddressModel.startSession();

  try {
    let updatedAddress;

    await session.withTransaction(async () => {
      const address = await AddressModel.findById(addressId).session(session);

      if (!address) {
        throw new ApiError(
          404,
          "Address not found. Please check the provided ID.",
        );
      }

      const hasIsDefault = Object.hasOwn(addressData, "isDefault");

      // Check for duplicate title for the same user
      if (
        addressData.title &&
        (await AddressModel.exists({
          title: addressData.title,
          _id: { $ne: addressId },
          user: address.user,
        }).session(session))
      ) {
        throw new ApiError(
          400,
          "An address with this title already exists for this user.",
        );
      }

      // Update address data
      const { isDefault: requestedIsDefault, ...otherData } = addressData;

      Object.assign(address, otherData);

      // Handle default address
      if (hasIsDefault && requestedIsDefault) {
        // Make this address the only default
        await AddressModel.updateMany(
          {
            user: address.user,
            _id: { $ne: addressId },
            isDefault: true,
          },
          { $set: { isDefault: false } },
          { session },
        );

        address.isDefault = true;
      } else if (hasIsDefault && !requestedIsDefault && address.isDefault) {
        // Remove default from current address
        await AddressModel.updateMany(
          {
            user: address.user,
            _id: { $ne: addressId },
            isDefault: true,
          },
          { $set: { isDefault: false } },
          { session },
        );

        // Assign default to another address
        const nextDefault = await AddressModel.findOneAndUpdate(
          {
            user: address.user,
            _id: { $ne: addressId },
          },
          { $set: { isDefault: true } },
          { new: true, session },
        );

        // Keep current address as default if it's the only one
        address.isDefault = !nextDefault;
      } else {
        // Preserve current default status
        const existingDefault = await AddressModel.exists({
          user: address.user,
          _id: { $ne: addressId },
          isDefault: true,
        }).session(session);

        if (!existingDefault) {
          address.isDefault = true;
        }
      }

      await address.save({ session });

      updatedAddress = address;
    });

    return updatedAddress;
  } finally {
    await session.endSession();
  }
};

const deleteAddressService = async (addressId) => {
  const address = await AddressModel.findById(addressId);

  if (!address) {
    throw new ApiError(404, "Address not found. Please check the provided ID.");
  }

  // Delete address
  await address.deleteOne();

  // Assign default to another address if deleted address was default
  if (address.isDefault) {
    await AddressModel.findOneAndUpdate(
      { user: address.user },
      { $set: { isDefault: true } },
      {
        sort: { createdAt: -1 },
        new: true,
      },
    );
  }

  return address;
};

module.exports = {
  getAddressesService,
  addNewAddressService,
  updateAddressService,
  deleteAddressService,
};
