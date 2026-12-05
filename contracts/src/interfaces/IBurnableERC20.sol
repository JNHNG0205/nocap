// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IBurnableERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
    function decimals() external view returns (uint8);
    /// @notice Burns from msg.sender.
    function burn(uint256 amount) external;
}
