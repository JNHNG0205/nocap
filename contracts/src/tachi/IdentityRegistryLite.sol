// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ERC-8004 Identity Registry for Tachi Signet only.
/// The official registry needs ~3.2M gas to deploy and Tachi caps transactions at 1M.
/// Same function selectors and events as erc-8004/erc-8004-contracts, so agent tools and log readers
/// work on both chains. Not an ERC-721: identities can't be transferred.
contract IdentityRegistryLite {
    struct MetadataEntry {
        string metadataKey;
        bytes metadataValue;
    }

    uint256 private lastId;
    mapping(uint256 => address) private owners;
    mapping(uint256 => string) private uris;
    mapping(uint256 => mapping(string => bytes)) private metadata;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event MetadataSet(
        uint256 indexed agentId, string indexed indexedMetadataKey, string metadataKey, bytes metadataValue
    );

    error UnknownAgent();
    error NotOwner();
    error ReservedKey();

    function register(string calldata agentURI, MetadataEntry[] calldata entries) external returns (uint256 agentId) {
        agentId = lastId++;
        owners[agentId] = msg.sender;
        uris[agentId] = agentURI;
        emit Registered(agentId, agentURI, msg.sender);
        _set(agentId, "agentWallet", abi.encodePacked(msg.sender));

        for (uint256 i; i < entries.length; ++i) {
            if (keccak256(bytes(entries[i].metadataKey)) == keccak256("agentWallet")) revert ReservedKey();
            _set(agentId, entries[i].metadataKey, entries[i].metadataValue);
        }
    }

    function setMetadata(uint256 agentId, string memory metadataKey, bytes memory metadataValue) external {
        if (ownerOf(agentId) != msg.sender) revert NotOwner();
        if (keccak256(bytes(metadataKey)) == keccak256("agentWallet")) revert ReservedKey();
        _set(agentId, metadataKey, metadataValue);
    }

    function ownerOf(uint256 agentId) public view returns (address owner) {
        owner = owners[agentId];
        if (owner == address(0)) revert UnknownAgent();
    }

    function tokenURI(uint256 agentId) external view returns (string memory) {
        ownerOf(agentId);
        return uris[agentId];
    }

    function getMetadata(uint256 agentId, string memory metadataKey) external view returns (bytes memory) {
        return metadata[agentId][metadataKey];
    }

    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool) {
        return ownerOf(agentId) == spender;
    }

    function _set(uint256 agentId, string memory key, bytes memory value) private {
        metadata[agentId][key] = value;
        emit MetadataSet(agentId, key, key, value);
    }
}
